import { ItemView, Notice, parseYaml, stringifyYaml, TFile, Vault, WorkspaceLeaf } from 'obsidian';
import { MindMap, Note, NoteList } from './types';
import { colour, formatContent, toNoteID } from './helpers';
import * as d3 from 'd3';
import { fsrs, FSRS, Grade, Grades, IPreview, Rating, show_diff_message } from 'ts-fsrs';
import AnastomosisPlugin from './main';

export const VIEW_TYPE_MIND_MAP = 'mind-map-view';
const MIN_ALPHA = 0.005;
const INITIAL_ALPHA = 0.5;
const INITIAL_ALPHADECAY = 0.02;
const DRAG_ALPHA = 0.1;
const DRAG_ALPHADECAY = 0.02;
const SCALE_EXTENT: [number, number] = [0.25, 4.0];
const xStretch = 1.5;

const STROKE_DASHARRAYS = [
  "4 2", 
  "4 2 2 2",
  "", 
  "4 2 2 2"
];

interface Node extends d3.SimulationNodeDatum {
  // index
  // x
  // y
  id: string; // path in root\parent\self format 
  content: Element; // display for viewing or revealed answer
  hidden: Element; // display for hidden answer
  collideRadius: number; // radius to allow space for text
  level: number; // level in list hierarchy. 0 if root
  listNumber: number; // number in ordered list. 0 if unordered
  linksTo: Link[]; // links to this node
  linksFrom: Link[]; // links from this node
  colour: number; // number in circular range [0, 1]
  // groups: number[]; // array of numbers indicating index of group
}

interface Link extends d3.SimulationLinkDatum<Node> {
  // source
  // target
  level: number; // level in list hierarchy. 0 if root
  parent: string | Node; // reference to parent note
  reviewed: boolean; // true if no card
  mindMap: StudyMindMap;
  note: Note;
  sourceGroups: number[][];
  targetGroup: number[];
  colour: number; // number in circular range [0, 1]
}

interface OrderedList {
  parentId: string; // id of parent
  nodeIds: string[] // array of nodes in the chain
}

enum ViewMode {
  Navigate, 
  Arrange,
  Study, 
};

enum SearchType {
  DepthFirst, 
  BreadthFirst, 
}

interface Transform {
  x: number, 
  y: number, 
  k: number, 
}

interface LayoutNode {
  id: string, 
  x: number,
  y: number,
}

interface StudyMindMap {
  title: string;
  id: string;
  fsrs: FSRS;
  noteList: NoteList;
}

function createButton(textContent: string, clickHandler: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = textContent;
  button.addEventListener('click', clickHandler);
  return button;
}

export class MindMapView extends ItemView {
  // mind map
  mindMaps: StudyMindMap[];
  noteLists: NoteList[];
  nodes: Node[];
  links: Link[];
  selectedParent: Node | null;
  interactableNodes: Node[];
  interactableLinks: Link[];
  
  // spaced repetition
  now: Date = new Date();
  cardPreview: IPreview = {} as IPreview;
  selectedNode: Node | null = null;
  selectedLink: Link | null = null;

  // force directed graph
  graphContainer: Element = {} as Element;
  simulation: d3.Simulation<Node, Link> = {} as d3.Simulation<Node, Link>;
  svg: d3.Selection<SVGSVGElement, unknown, null, undefined> = {} as d3.Selection<SVGSVGElement, unknown, null, undefined>;
  g: d3.Selection<SVGGElement, unknown, null, undefined> = {} as d3.Selection<SVGGElement, unknown, null, undefined>;
  link: d3.Selection<SVGLineElement, Link, SVGGElement, unknown> = {} as d3.Selection<SVGLineElement, Link, SVGGElement, unknown>;
  node: d3.Selection<SVGCircleElement, Node, SVGGElement, unknown> = {} as d3.Selection<SVGCircleElement, Node, SVGGElement, unknown>;
  zoom: d3.ZoomBehavior<SVGSVGElement, unknown> = {} as d3.ZoomBehavior<SVGSVGElement, unknown>;
  
  ratingInterfaceAnchor: HTMLElement = {} as HTMLElement;
  ratingInterface: HTMLElement = {} as HTMLElement;
  ratingInterfaceOffset = 0; // amount to lower interface to show the content
  ratingButtons: Element[] = [];
  // labels: HTMLElement[] = [];
  labels: d3.Selection<HTMLSpanElement, Node, HTMLElement, unknown> = {} as d3.Selection<HTMLSpanElement, Node, HTMLElement, unknown>;
  labelContainer: HTMLElement = {} as HTMLElement;
  labelAnchors: HTMLElement[] = [];

  // styling
  width = 800;
  height = 600;
  baseFontSize = 12;
  maxFontScale = 1.5;
  transform: Transform = {
    x: 0,
    y: 0, 
    k: 1, 
  };

  studyButton: Element = {} as Element;
  studyButtonHandler: () => void = () => {};

  searchType = SearchType.DepthFirst;
  searchTypeButton: Element = {} as Element;
  searchTypeButtonHandler = () => this.changeSearchType();

  viewModeButton: Element = {} as Element;
  viewMode = ViewMode.Arrange;
  viewModeButtonHandler = () => this.changeViewMode();

  simulationButton: Element = {} as Element;
  simulationRunning = false;
  simulationButtonHandler = () => this.toggleSimulation();

  nextNodeButton: Element = {} as Element;
  nextNodeButtonHandler = () => {};

  showLabels = true;
  toggleLabelButton: Element = {} as Element;
  toggleLabelButtonHandler = () => this.toggleLabels();

  // saveProgressCallback = () => {};
  // saveLayoutCallback = (layout: MindMapLayout) => {};

  sized = false;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);

    this.mindMaps = [];
    this.noteLists = [];
    this.nodes = [];
    this.links = [];
    this.selectedParent = null;
    this.interactableNodes = [];
    this.interactableLinks = [];
  }

  getViewType() {
    return VIEW_TYPE_MIND_MAP;
  }

  getDisplayText() {
    return 'Anastomosis: Mind map viewer';
  }

  async onOpen() {
    this.graphContainer = document.createElement('div');
    this.graphContainer.addClass('mind-map-view-graph-container');

    this.studyButton = createButton("Study", this.studyButtonHandler);
    this.searchTypeButton = createButton("Search type: Depth-first", this.searchTypeButtonHandler);
    this.viewModeButton = createButton(`Mode: ${ViewMode[this.viewMode]}`, this.viewModeButtonHandler);
    this.simulationButton = createButton("Stop simulation", this.simulationButtonHandler)
    this.nextNodeButton = createButton("Go to next node", () => {
      this.changeViewMode(ViewMode.Study);
      this.study();
    });
    this.toggleLabelButton = createButton("Hide labels", this.toggleLabelButtonHandler);
    
    this.ratingInterfaceAnchor = document.createElement('div');
    this.ratingInterfaceAnchor.addClass('mind-map-rating-interface-anchor');
    this.ratingInterface = document.createElement('div');
    this.ratingInterface.addClass("mind-map-rating-interface");
    this.ratingButtons = [];
    for (let i = 0; i < 4; i++) {
      const button = document.createElement('button');
      button.addClass('mind-map-rating-interface-button');
      button.addClass(`mind-map-rating-interface-${["again", "hard", "good", "easy"][i]}`);
      button.textContent = ["Again", "Hard", "Good", "Easy"][i];
      button.addEventListener('click', () => this.handleRatingInput(Grades[i]));
      this.ratingButtons[i] = button;
      this.ratingInterface.appendChild(this.ratingButtons[i]);
    }
    this.ratingInterface.hide();
    this.ratingInterfaceAnchor.appendChild(this.ratingInterface);

    this.labelContainer = document.createElement('div');
    this.labelContainer.addClass("mind-map-label-container");

    const container = this.containerEl.children[1];
    container.addClass('mind-map-view-container');
    container.empty();
    container.appendChild(this.graphContainer);
    
    const header = this.containerEl.querySelector(".view-header") as HTMLElement | null;
    if (header) {
      const actionsContainer =
        header.querySelector(".view-actions") ||
        header.querySelector(".view-header-actions") ||
        header;
      // actionsContainer.appendChild(this.studyButton);
      actionsContainer.appendChild(this.searchTypeButton);
      actionsContainer.appendChild(this.viewModeButton);
      actionsContainer.appendChild(this.simulationButton);
      // actionsContainer.appendChild(this.toggleLabelButton);
    }

    container.setAttribute('tabindex', '0');
    (container as HTMLElement).focus();
    this.registerDomEvent(container as HTMLElement, 'keypress', (ev: KeyboardEvent) => this.keyPressHandler(ev));
    this.registerDomEvent(window, 'keypress', (ev: KeyboardEvent) => this.keyPressHandler(ev));
    
    this.graphContainer.empty();
    this.graphContainer.appendChild(this.labelContainer);
    this.graphContainer.appendChild(this.ratingInterfaceAnchor);
  }

  async onClose() {
    this.studyButton.removeEventListener("click", this.studyButtonHandler);
    this.studyButton.remove();
    this.searchTypeButton.removeEventListener('click', this.searchTypeButtonHandler);
    this.searchTypeButton.remove();
    this.viewModeButton.removeEventListener('click', this.viewModeButtonHandler);
    this.viewModeButton.remove();
    this.simulationButton.removeEventListener('click', this.simulationButtonHandler);
    this.simulationButton.remove();
    this.nextNodeButton.removeEventListener('click', this.nextNodeButtonHandler);
    this.nextNodeButton.remove();
  }

  onResize() {
    if (this.app.workspace.getActiveViewOfType(MindMapView)) {
      // console.log("MindMapView.onResize()");
      this.width = this.graphContainer.clientWidth;
      this.height = this.graphContainer.clientHeight;
      if (this.simulation.nodes.length !== 0) {
        this.svg.attr("viewBox", [-this.width / 2, -this.height / 2, this.width, this.height]);
        this.zoom = this.zoom.extent([[-this.width / 2, -this.height / 2], [this.width / 2, this.height / 2]]);
        this.focusNodes();
      }
    }
  }

  keyPressHandler(event: KeyboardEvent) {
    if (this.selectedNode) {
      switch (event.key) {
        case '1':
          this.handleRatingInput(Rating.Again);
          break;
        case '2':
          this.handleRatingInput(Rating.Hard);
          break;
        case ' ':
        case '3':
          this.handleRatingInput(Rating.Good);
          break;
        case '4':
          this.handleRatingInput(Rating.Easy);
          break;
      }
    }
  }

  async loadMindMap(plugin: AnastomosisPlugin, mindMap: MindMap, file: TFile, noteList: NoteList) {
    // console.log("loadMindMap(): noteList", noteList);
    const studyMindMap = {
      title: mindMap.title, 
      id: file.basename + "-" + mindMap.title,
      fsrs: fsrs(mindMap.studySettings), 
      noteList, 
    };
    if (this.mindMaps.some(map => map.id === studyMindMap.id)) {
      new Notice("Anastomosis: Mind map already open.");
      return;
    }
    this.mindMaps.push(studyMindMap);
    const index = this.mindMaps.length - 1;
    
	  const vault = this.app.vault;
    let layoutNodes: LayoutNode[] = [];
    const layoutFile = vault.getFileByPath(layoutPath(this.mindMaps));
    let presetLayout = false;
    if (layoutFile) {
      const yaml = await vault.cachedRead(layoutFile);
      layoutNodes = parseYaml(yaml);
      presetLayout = true;
    }

    // add central node (title)
    let content = document.createElement('span');
    content.textContent = mindMap.title;
    content.addClass('mind-map-label-title');
    const centreNode: Node = {
      id: studyMindMap.id,
      content, 
      hidden: content, 
      collideRadius: collideRadius(content, content), 
      level: 0,
      listNumber: 0, 
      linksTo: [], 
      linksFrom: [], 
      colour: (increments[1] * index) % 1,
    }
    this.nodes.push(centreNode);

    // create path tree
    const paths: string[][] = [];
    let path: string[] = [studyMindMap.id];
    for (let note of noteList.notes) {
      let id = toNoteID(note.content);
      path = path.slice(0, note.level + 1);
      path.push(id);
      paths.push(path);
    }

    // index ordered lists
    const orderedLists: OrderedList[] = [];
    noteList.notes.forEach((item, i) => {
      const listNumber = item.listNumber;
      if (listNumber == 0) return;

      let path = paths[i];
      let id = path.join('\\');
      let parentId = path.slice(0, -1).join('\\');

      const chainIndex = orderedLists.findIndex((chain) => chain.parentId === parentId);
      if (chainIndex != -1) {
        orderedLists[chainIndex].nodeIds[listNumber - 1] = id; // assign chain
      } else {
        let index = orderedLists.push({
          parentId, 
          nodeIds: [],
        });
        orderedLists[index - 1].nodeIds[listNumber - 1] = id;
      }
    });
    // verify
    // console.log("loadMindMap() ordered lists:", orderedLists)
    for (let list of orderedLists) {
      if (list.nodeIds.some(id => id === undefined)) {
        console.log("loadMindMap() Error: list entry missing.", list);
        return;
      }
    }

    // populate nodes and links
    const now = new Date();
    const firstNewLinkIndex = this.links.length;
    noteList.notes.forEach((note, i) => {
      const path = paths[i];
      let id;
      
      // check crosslinks
      let newNode = true;
      if (note.id) {
        const group = noteList.groups.find((group) => group.id === note.id);
        if (group) {
          id = paths[group.ref].join('\\');
          newNode = i == group.ref;
        } else {
          id = paths[i].join('\\');
        }
      } else {
        id = path.join('\\');
      }

      const listNumber = note.listNumber;
      let parentId = path.slice(0, -1).join('\\');
      let sourceId = parentId;
      if (listNumber > 1) { // node in a chain
        let list = orderedLists.find((group) => group.parentId === parentId);
        if (!list) {
          console.log("loadMindMap() list not found", paths, note, path);
        }
        sourceId = list!.nodeIds[listNumber - 2];
      }

      const level = path.length - 1;
      if (newNode) { // only add unique nodes
        const { content, hidden } = formatContent(document, note.content, this.viewImage);
        const node: Node = {
          id, 
          content, 
          hidden,
          collideRadius: collideRadius(content, hidden), 
          level, 
          listNumber, 
          linksTo: [], 
          linksFrom: [], 
          colour: 0,
          // groups: [], 
        };
        this.nodes.push(node);
      }

      const study = note.card ? true : false;
      this.links.push({
        source: sourceId, 
        target: id, 
        level, 
        parent: parentId, 
        reviewed: study ? note.card!.due > now : true, 
        mindMap: studyMindMap, 
        note,
        sourceGroups: [], 
        targetGroup: [], 
        colour: (increments[1] * index) % 1, 
      });
    });

    this.links.slice(firstNewLinkIndex).forEach((link, i) => {
      const sourceNode = this.nodes.find(node => node.id === link.source);
      if (sourceNode) {
        sourceNode.linksFrom.push(link);
      } else {
        console.log("loadMindMap() source node not found", link.source);
      }
      const targetNode = this.nodes.find(node => node.id === link.target);
      if (targetNode) {
        targetNode.linksTo.push(link);
      } else {
        console.log("loadMindMap() target node not found", link.target);
      }
      const parentNode = this.nodes.find(node => node.id === link.parent);
      if (parentNode) {
        link.parent = parentNode;
      } else {
        console.log("loadMindMap() parent node not found", link.parent);
      }
    });

    if (presetLayout) {
      this.nodes.forEach(node => {
        const layoutNode = layoutNodes.find(n => node.id === n.id);
        if (layoutNode) {
          node.x = layoutNode.x;
          node.y = layoutNode.y;
        }
      });
    }

    this.createGraph(presetLayout ? MIN_ALPHA : INITIAL_ALPHA);
  }

  async createGraph(startAlpha: number) {
    this.simulation = d3.forceSimulation<Node>(this.nodes)
      .force('link', d3.forceLink<Node, Link>(this.links).id(d => d.id).strength(d => 0.25 * (d.note.content.endsWith(':') ? 4 : 1)))
      .force('collide', d3.forceCollide().radius(d => (d as Node).collideRadius * this.baseFontSize * (1 + 1 / ((d as Node).level + 1))).strength(0.25))
      .force('center', d3.forceCenter()) // separate mind maps will repel each other indefinitely
      .force('forceX', d3.forceX().strength(0.01 * this.mindMaps.length))
      .force('forceY', d3.forceY().strength(0.01 * this.mindMaps.length))
      .force('charge', d3.forceManyBody().strength(d => -100 / ((d as Node).linksFrom.length + 1)))
      .alpha(startAlpha)
      .alphaDecay(INITIAL_ALPHADECAY)
      .alphaMin(MIN_ALPHA)
      .on('tick', () => this.updateGraph());

    const svg = d3.select(this.graphContainer).selectChild<SVGSVGElement>('svg');
    if (!svg.node()) {
      // console.log("createGraph() svg does not exist", svg);
      this.svg = d3.select(this.graphContainer).append('svg');
    } else {
      // console.log("createGraph() svg exists", svg);
      this.svg = svg;
    }
    this.svg
      .attr("width", "100%")
      .attr("height", "100%")
      .attr("viewBox", [-this.width / 2, -this.height / 2, this.width, this.height])
      .on('click', () => this.handleBackgroundClick());
    
    let g = this.svg.selectChild<SVGGElement>('g');
    if (!g.node()) {
      g = this.svg.append('g');
    }
    
    // set node colours
    let links: Link[] = [];
    let lvl = 1;
    while ((links = this.links.filter(link => link.level == lvl)).length != 0) {
      // console.log("loadMindMap() nodes at level", lvl, nodes);
      links.forEach((link, l) => {
        const parent = (link.parent as Node);
        const numSiblings = parent.linksFrom.length;
        const offset = (increments[lvl] * 0.5 + increments[lvl + 1] * (l % numSiblings)) % increments[lvl] - increments[lvl] * 0.5;
        link.colour = (parent.colour + offset) % 1;
      });
      // node inherits colours from equal or lower level links
      links.forEach((link, l) => {
        const target = (link.target as Node);
        if (target.level == link.level) {
          target.colour = circularMean(target.linksTo.filter(linkTo => linkTo.level <= target.level).map(linkTo => linkTo.colour));
        }
      });
      lvl++;
    }
    this.link = g.selectAll<SVGLineElement, Link>('line')
      .data(this.links, link => (link.source as Node).index + "->" + (link.target as Node).index)
      .join('line')
      .attr('id', link => (link.source as Node).index + "->" + (link.target as Node).index)
      .attr('stroke', d => linkStroke(this.viewMode, d))
      .attr('stroke-dasharray', d => linkStrokeDasharray(this.viewMode, d))
      .attr('stroke-width', d => linkStrokeWeight(d));

    /* Labels */
    this.labelContainer.empty();
    this.labelAnchors = [];
    for (const node of this.nodes) {
      const anchor = document.createElement('div');
      anchor.addClass("mind-map-label-anchor");

      const label = document.createElement('span');
      label.addClass("mind-map-label");
      label.append(node.content);
      label.style.fontSize = `${100 + 100 / (node.level + 1)}%`
      
      anchor.style.fontSize = fontSize(this.baseFontSize, this.baseFontSize * this.maxFontScale, node.level);
      anchor.style.width = `${node.collideRadius * 1.5}em`;
      anchor.appendChild(label);
      this.labelAnchors.push(anchor);
      this.labelContainer.appendChild(anchor);
    }
    this.labels = d3.select(this.labelContainer)
      .selectAll<HTMLSpanElement, Node>('.mind-map-label')
      .data(this.nodes)
      .attr('id', node => node.id)
      .style('border-color', node => d3.interpolateRainbow(node.colour)/* labelBorderColour(node) */)
      .on('click', (event: any, node: Node) => {
        event.stopPropagation();
        this.handleNodeClick(event, node);
      })
      .call(d3.drag<HTMLSpanElement, Node>()
        .on('start', (event, d) => {
            if (this.viewMode != ViewMode.Arrange) return;
            if (!event.active) this.simulation.alpha(DRAG_ALPHA).alphaTarget(DRAG_ALPHA).restart();
            d.fx = d.x ? d.x : null;
            d.fy = d.y ? d.y : null;
        })
        .on('drag', (event, d) => {
            if (this.viewMode != ViewMode.Arrange) return;
            const k = this.transform.k;
            d.fx = d.x! + event.dx / k / xStretch;
            d.fy = d.y! + event.dy / k;
        })
        .on('end', (event, d) => {
            if (!event.active) this.simulation.alphaTarget(0).alphaDecay(DRAG_ALPHADECAY);
            d.fx = null;
            d.fy = null;
        })
      );

    /* Zoom behaviour */
    this.zoom = d3.zoom<SVGSVGElement, unknown>()
      .extent([[-this.width / 2, -this.height / 2], [this.width / 2, this.height / 2]])
      .scaleExtent(SCALE_EXTENT)
      .on("zoom", (event) => this.zoomed(event));
    this.svg.call(this.zoom);

    if (!this.sized) {
      this.onResize();
    }
  }

  updateGraph() {
    console.log("updateGraph()");
    if (this.simulationRunning) {
      this.simulation.alphaTarget(INITIAL_ALPHA);
    }
    
    this.link
      .attr('x1', d => (d.source as Node).x! * xStretch)
      .attr('y1', d => (d.source as Node).y!)
      .attr('x2', d => (d.target as Node).x! * xStretch)
      .attr('y2', d => (d.target as Node).y!);

    this.simulation.nodes().forEach((node, i) => {
      const k = this.transform.k;
      const tx = node.x! * xStretch * k;
      const ty = node.y! * k;
      this.labelAnchors[i].style.left = tx.toString() + "px";
      this.labelAnchors[i].style.top = ty + "px";
    });
    
    if (this.simulation.alpha() < MIN_ALPHA) {
      this.toggleSimulation(false);
      this.saveLayout();
    }
  }

  handleBackgroundClick() {
    if (this.viewMode != ViewMode.Study) {
      this.focusNodes();
    }
  }

  handleNodeClick(event: any, node: Node) {
    switch (this.viewMode) {
      case ViewMode.Arrange: 
        break;
      case ViewMode.Navigate:
        this.focusNodes(node, 2, 2);
        break;
      case ViewMode.Study:
        if (!this.selectedNode) {
          if (!this.interactableNodes.contains(node)) {
            break;
          }
          this.studyNodeInteract(event, node);
        }
        break;
    }
  }

  studyNodeInteract(event: any, node: Node) {
    this.now = new Date();
    const link = this.interactableLinks.find(link => link.target == node);
    if (link === undefined) {
      console.log("studyNodeInteract() error: link does not exist. interactable:", this.interactableLinks, "node:", node);
      return;
    }
    const card = link.note.card;
    if (!card) {
      console.log("studyNodeInteract() error: card does not exist.");
      return;
    }
    this.selectedLink = link;
    this.cardPreview = link.mindMap.fsrs.repeat(card, this.now);
    this.selectedNode = node;
    this.interactableNodes.remove(node);
    this.interactableLinks.remove(link);

    this.labelAnchors[node.index!].children[0].replaceChildren(node.content);
    this.showRatingInterface(event, node);
  }

  showRatingInterface(event: any, node: Node) {
    const x = node.x! * xStretch;
    const y = node.y!;
    this.ratingInterfaceOffset = this.labelAnchors[node.index!].children[0].clientHeight / 2 + this.baseFontSize * this.transform.k * 0.5;
    this.ratingInterface.show();
    this.ratingInterfaceAnchor.style.left = (this.width / 2 + (x * this.transform.k) + this.transform.x).toString() + "px";
    this.ratingInterfaceAnchor.style.top = (this.height / 2 + (y * this.transform.k) + this.transform.y + this.ratingInterfaceOffset).toString() + "px";
    let i = 0;
    for (const item of this.cardPreview) {
      const card = item.card;
      const diff = show_diff_message(card.due, this.now, true, [" min", " d"]);
      this.ratingButtons[i].textContent = `${["Again", "Hard", "Good", "Easy"][i]} (${diff})`;
      i++;
    }
  }

  deselect() {
    this.selectedNode = null;
    this.selectedLink = null;
    this.ratingInterface.hide();
  }

  handleRatingInput(grade: Grade) {
    this.selectedLink!.note.card = this.cardPreview[grade].card;
    // console.log(`handleRatingInput() ${this.links[this.selectedLinkIndex!].source} -> ${this.links[this.selectedLinkIndex!].target}; new card:`, this.links[this.selectedLinkIndex!].card);
    console.log(
      "handleRatingInput() studied:", 
      this.selectedLink!.source, "->", this.selectedLink!.target, 
      "rating:", grade,
      "new card:", this.selectedLink!.note.card
    );
    this.deselect();
    if (this.interactableNodes.length == 0) this.study();
  }

  zoomed(event: d3.D3ZoomEvent<SVGSVGElement, unknown>) {
    this.transform = {
      x: event.transform.x, 
      y: event.transform.y, 
      k: event.transform.k, 
    }

    const transform = event.transform.toString();

    // this.link.attr("transform", transform); // updates every link element
    const g = this.svg.selectChild();
    g.attr('transform', transform);

    const x = event.transform.x;
    const y = event.transform.y;
    const k = event.transform.k;
    this.labels.each((d, i) => {
      const tx = d.x! * xStretch * k;
      const ty = d.y! * k;
      this.labelAnchors[i].style.left = tx.toString() + "px";
      this.labelAnchors[i].style.top = ty + "px";
    });
    this.labelContainer.style.fontSize = `${this.baseFontSize * k}px`
    this.labelContainer.style.setProperty("--label-padding",`${this.baseFontSize * 0.5 * k}px`);
      
    if (this.selectedNode) {
      const nodePosition = [this.selectedNode.x!, this.selectedNode.y!];
      this.ratingInterfaceAnchor.style.left = (this.width / 2 + (nodePosition[0] * xStretch * k + x)).toString() + "px";
      this.ratingInterfaceAnchor.style.top = (this.height / 2 + nodePosition[1] * k + y + this.ratingInterfaceOffset).toString() + "px";
    }

    this.labelContainer.style.left = (this.width / 2 + x).toString() + "px";
    this.labelContainer.style.top = (this.height / 2 + y).toString() + "px";
  }

  focusNodes(node?: Node, backDepth?: number, forwardDepth?: number) {
    let nodes: Node[] = [];
    backDepth = backDepth ? backDepth : 0;
    forwardDepth = forwardDepth ? forwardDepth : (backDepth ? backDepth : 0);

    if (node) {
      nodes = relatedNodes(this.links, node, backDepth, forwardDepth);
      this.updateVisibility(nodes);
    } else {
      nodes = this.nodes;
      this.updateVisibility();
    }

    const xCoords = nodes.map((node) => node.x ? node.x * xStretch : 0);
    const yCoords = nodes.map((node) => node.y ?? 0);
    let minX = Math.min(...xCoords);
    let maxX = Math.max(...xCoords);
    let minY = Math.min(...yCoords);
    let maxY = Math.max(...yCoords);
    const frameCentreX = (minX + maxX) * 0.5;
    const frameCentreY = (minY + maxY) * 0.5;
    const frameWidth = Math.max(maxX - minX, 1) + 120 * xStretch;
    const frameHeight = Math.max(maxY - minY, 1) + 120;
    const scaleF = Math.min(this.width / frameWidth, this.height / frameHeight);
    const transform = d3.zoomIdentity
        .scale(Math.min(Math.max(scaleF, SCALE_EXTENT[0]), SCALE_EXTENT[1]))
        .translate(-frameCentreX, -frameCentreY);

    this.svg.transition().duration(500).call(
      this.zoom.transform,
      transform, 
    );
  }

  toggleLabels() {
    this.showLabels = !this.showLabels;
    this.toggleLabelButton.textContent = `${this.showLabels ? "Hide" : "Show"} labels`;
    if (this.showLabels) {
      this.labelAnchors.forEach(anchor => anchor.show());
    } else {
      this.labelAnchors.forEach(anchor => anchor.hide());
    }
  }

  updateVisibility(nodes?: Node[]) {
    if (!nodes) {
      this.link.attr('opacity', "100%");
      this.labels.style('opacity', "100%");
      return;
    }

    if (this.viewMode == ViewMode.Navigate) {
      this.link.attr('opacity', d => {
        const containsTarget = nodes.contains(d.target as Node);
        const containsSource = nodes.contains(d.source as Node);
        return containsTarget && containsSource ? "100%" : "25%";
      });
      this.labels.style('opacity', d => nodes.contains(d) ? "100%" : "25%")
    } else if (this.viewMode == ViewMode.Study) {
      this.link.attr('opacity', d => {
        const containsTarget = nodes.contains(d.target as Node);
        const containsSource = nodes.contains(d.source as Node);
        if (containsTarget && containsSource) {
          // if (this.interactableLinks.contains(d)) {
          //   return "100%";
          // } else {
          //   return "50%";
          // }
          return "100%";
        } else {
          return "25%";
        }
      });
      this.labels.style('opacity', d => {
        if (nodes.contains(d)) {
          // if (this.interactableNodes.contains(d)) {
          //   return "100%";
          // } else {
          //   return "50%";
          // }
          return "100%";
        } else {
          return "25%";
        }
      });
    }
  }

  changeViewMode(mode?: ViewMode) {
    this.toggleSimulation(false);
    if (mode) {
      this.viewMode = mode;
    } else {
      switch(this.viewMode) { // cycle through options
        case ViewMode.Arrange: 
          this.viewMode = ViewMode.Navigate; 
          this.focusNodes();
          break;
        case ViewMode.Navigate: 
          this.viewMode = ViewMode.Study; 
          this.study();
          break;
        case ViewMode.Study:
          this.viewMode = ViewMode.Arrange; 
          this.focusNodes();
          break;
      }
    }
    this.viewModeButton.textContent = [
      "Mode: Navigate", 
      "Mode: Arrange", 
      "Mode: Study"
    ][this.viewMode];

    if (this.viewMode != ViewMode.Study) {
      this.interactableNodes = [];
      this.interactableLinks = [];
      this.deselect();
      this.focusNodes();
    }

    this.updateGraphics();
  }

  updateGraphics() {
    this.link.attr('stroke', d => linkStroke(this.viewMode, d));
    this.link.attr('stroke-dasharray', d => linkStrokeDasharray(this.viewMode, d));
    if (this.viewMode == ViewMode.Study) {
      const hiddenNodes = new Array(this.nodes.length).fill(false);
      this.links.forEach(link => {
        if (!link.reviewed) hiddenNodes[(link.target as Node).index!] = true;
      });
      this.labelAnchors.forEach((anchor, i) => {
        const node = this.nodes[i];
        const text = hiddenNodes[i] ? node.hidden : node.content;
        anchor.children[0].replaceChildren(text);
      });
    } else {
      this.labelAnchors.forEach((anchor, i) => anchor.children[0].replaceChildren(this.nodes[i].content));
    }
  }

  toggleSimulation(on?: boolean) {
    this.simulationRunning = on ?? !this.simulationRunning;
    if (this.simulationRunning) {
      this.simulationButton.textContent = "Stop simulation";
      this.simulation.alpha(INITIAL_ALPHA).alphaDecay(INITIAL_ALPHADECAY).restart();
    } else {
      this.simulationButton.textContent = "Run simulation";
      this.simulation.alphaTarget(0).alphaDecay(INITIAL_ALPHADECAY);
    }
  }

  changeSearchType() {
    switch(this.searchType) {
      case SearchType.BreadthFirst:
        this.searchType = SearchType.DepthFirst;
        this.searchTypeButton.textContent = "Search type: Depth-first";
        break;
      case SearchType.DepthFirst:
        this.searchType = SearchType.BreadthFirst;
        this.searchTypeButton.textContent = "Search type: Breadth-first";
        break;
    }
  }

  // sets interactable nodes and links
  setInteractable(parent: Node) {
    const links = this.links.filter(link => link.parent == parent).filter(link => link.note.card && !link.reviewed) // has card and is not reviewed
    this.interactableNodes = links.map(link => link.target as Node);
    this.interactableLinks = links;
  }

  updateDue() {
    this.now = new Date();
    this.links.forEach((link, i) => {
      if (!link.note.card) return;
      this.links[i].reviewed = link.note.card.due > this.now;
    });
    this.updateGraphics();
  }

  study() {
    this.updateDue();
    const linksDue = this.links.filter(link => link.note.card && !link.reviewed); // links with unreviewed cards
    const nodes = linksDue.map(link => link.target as Node);

    if (nodes.length == 0) {
      new Notice("No notes due", 0);
      this.selectedNode = null;
      this.interactableNodes = [];
      this.interactableLinks = [];
      return;
    }

    linksDue.sort((a, b) => a.level - b.level);
    const parent = linksDue[0].parent as Node;
    this.selectedParent = parent;
    this.setInteractable(parent);
    this.focusNodes(parent, 1, 1);
  }

  viewImage(url: string) {

  }

  async saveLayout() {
    let id: string;
    let x: number;
    let y: number;
    const layoutNodes = [];
    for (const node of this.nodes) {
      id = node.id;
      x = Math.round(node.x!);
      y = Math.round(node.y!);
      layoutNodes.push({ id, x, y });
    }
    const data = stringifyYaml(layoutNodes);
    const vault = this.app.vault;
    const folder = vault.getFolderByPath("anastomosis-layouts");
    // console.log("saveLayout() folder", folder);
    if (!folder) {
      // vault.createFolder("anastomosis-layouts");
    }
    const path = layoutPath(this.mindMaps);
    const file = vault.getFileByPath(path);
    // console.log("saveLayout() file", path, file);
    try {
      if (!file) {
        vault.create(path, data);
      } else {
        vault.process(file, () => data)
      }
    }
    catch (e) {
      new Notice("Anastomosis: Error saving layout.");
      console.log("saveLayout() error", e);
    }
  }
}

function layoutPath(maps: StudyMindMap[]): string {
  const ids = maps.map(map => map.id);
  return `anastomosis-layouts/${ids.sort().join('+')}.yaml`;
}

function relatedNodes(links: Link[], node: Node, backDepth: number, forwardDepth: number): Node[] {
  let relatedNodes: Node[] = []; // final list of nodes
  let parents: Node[] = [node]; // parent nodes, parents of parents, to back depth
  let children: Node[] = [node]; // child nodes, children of children, to forward depth

  let startIndex = 0; // start of index list to branch from
  let newIndex = 0;
  for (let d = 0; d < backDepth; d++) {
    newIndex = parents.length; 
    parents.slice(startIndex).forEach(parent => {
      parents.push(...parent.linksTo.map(link => link.parent as Node));
    });
    startIndex = newIndex; // start from the new nodes next iteration
  }
  startIndex = 0;
  for (let d = 0; d < forwardDepth; d++) {
    newIndex = children.length;
    children.slice(startIndex).forEach((child) => {
      const linksFromNode = links.filter(link => link.source == child || link.parent == child);
      children.push(...linksFromNode.map(link => link.target as Node));
    });
    startIndex = newIndex; // start from the new nodes next iteration
  }
  parents.forEach(node => {
    if (!relatedNodes.contains(node)) relatedNodes.push(node);
  });
  children.forEach(node => {
    if (!relatedNodes.contains(node)) relatedNodes.push(node);
  });
  return relatedNodes;
}

function nodeRadius (node: Node) { 
  if (node.level == 0) {
    return 18;
  } else {
    return 12 + 6 / (node.level + 1);
  }
};

function nodeFill(mode: ViewMode, node: Node, linkArray: Link[]): string {
  // if (mode == ViewMode.Study) {
  //   if (!node.hasStudyableChildren) {
  //     if (node.centre) return "grey";
  //     return colour(node.level);
  //   } else {
  //     const links = node.links.map(i => linkArray[i]);
  //     let lowestState = Math.min(...links.filter(link => link.card).map(link => link.card!.state));
  //     return cardStateColours[lowestState];
  //   }
  // } else {
  //   return node.centre ? 'white' : colour(node.level);
  // }
  return node.level == 0 ? 'white' : colour(node.level);
}

// angles in range [0, 1]
function circularMean(values: number[]): number {
  const angles = values.map(v => v * Math.PI * 2);
  const sines = angles.map(a => Math.sin(a));
  const cosines = angles.map(a => Math.cos(a));
  const meanSine = d3.mean(sines) ?? 0;
  const meanCosine = d3.mean(cosines) ?? 1;
  const meanAngle = Math.atan2(meanSine, meanCosine);
  const value = meanAngle / Math.PI * 0.5;
  return value < 0 ? value + 1 : value;
}

const INV_PHI_SQ = 2 / (3 + 5**0.5);
const increments = new Array(16).fill(0).map((_, i) => INV_PHI_SQ**i);

// function labelBorderColour(node: Node): string {
//   let total = 0;
//   node.groups.forEach((i, d) => { // group i, depth d
//     const offset = (increments[d + 1] * i) % increments[d]/*  - increments[d] * 0.5 */;
//     total += offset;
//   });
//   return d3.interpolateRainbow(((total % 1) + 1) % 1);
// }

function linkStroke(mode: ViewMode, link: Link): string {
  return d3.interpolateRainbow(link.colour);
}

function linkStrokeDasharray(mode: ViewMode, link: Link): string {
  if (mode == ViewMode.Study) {
    if (link.note.card) {
      if (!link.reviewed) return "8 4";
    }
  }
  return "";
}

function linkStrokeWeight(link: Link) {
  return 2 + 8 / (link.level + 1);
}

function fontSize(min: number, max: number, level: number, unit?: string): any {
  // const d = max - min;
  // const size = (Math.round((d / (level + 1) + min) * 2) * 0.5);
  // return unit ? size.toString() + unit : size;
  return min;
}

function collideRadius(content: Element, hidden: Element): number {
  let numImages = content.getElementsByClassName('fragment-image').length;
  let contentRadius = Math.sqrt(content.textContent.length + numImages * 8);
  let hiddenRadius = Math.sqrt(hidden.textContent.length + numImages * 8);
  return Math.max(contentRadius, hiddenRadius);
}