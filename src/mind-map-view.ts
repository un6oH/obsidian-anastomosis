import { ItemView, Notice, parseYaml, TFile, WorkspaceLeaf } from 'obsidian';
import { MindMap, Note, NoteList } from './types';
import { colour, formatContent, toNoteID } from './helpers';
import * as d3 from 'd3';
import { fsrs, FSRS, Grade, Grades, IPreview, Rating, show_diff_message } from 'ts-fsrs';
import AnastomosisPlugin from './main';

export const VIEW_TYPE_MIND_MAP = 'mind-map-view';
const MIN_ALPHA = 0.005;
const INITIAL_ALPHA = 0.5;
const INITIAL_ALPHADECAY = 0.05;
const DRAG_ALPHA = INITIAL_ALPHA;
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
  id: string; // path in root\parent\self format 
  // index: number; // 0-based index assigned by forces()
  content: Element; // display for viewing or revealed answer
  hidden: Element; // display for hidden answer
  collideRadius: number; // radius to allow space for text
  level: number; // level in list hierarchy. 0 if root
  listNumber: number; // number in ordered list. 0 if unordered
  linksTo: Link[]; // links to this node
  linksFrom: Link[]; // links from this node
  mindMap: StudyMindMap;
}

interface Link extends d3.SimulationLinkDatum<Node> {
  // index: number;
  // source: string | Node;
  // target: string | Node;
  level: number; // level in list hierarchy. 0 if root
  parent: string | Node; // reference to parent note
  // card: Card | undefined;
  reviewed: boolean; // true if no card
  mindMap: StudyMindMap;
  note: Note;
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

interface MindMapLayout {
  mindMaps: string[]; // mind map ids
  nodes: LayoutNode[];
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
  notes: Note[];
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
  labels: HTMLElement[] = [];
  labelContainer: HTMLElement = {} as HTMLElement;
  labelAnchors: HTMLElement[] = [];

  // styling
  width = 480;
  height = 360;
  minFontSize = 14;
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
  viewMode = ViewMode.Navigate;
  viewModeButtonHandler = () => this.changeViewMode();

  simulationButton: Element = {} as Element;
  simulationRunning = false;
  simulationButtonHandler = () => this.toggleSimulation();

  nextNodeButton: Element = {} as Element;
  nextNodeButtonHandler = () => {};

  showLabels = true;
  toggleLabelButton: Element = {} as Element;
  toggleLabelButtonHandler = () => this.toggleLabels();

  saveProgressCallback = () => {};
  saveLayoutCallback = (layout: MindMapLayout) => {};

  sized = false;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);

    this.mindMaps = [];
    this.notes = [];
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
    this.simulationButton = createButton("Run simulation", this.simulationButtonHandler)
    this.nextNodeButton = createButton("Go to next node", () => {
      this.changeViewMode(ViewMode.Study);
      this.goToNextNode();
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
    // add to graph container in createGraph()

    this.labelContainer = document.createElement('div');
    this.labelContainer.inert = true;
    this.labelContainer.addClass("mind-map-label-container");
    // add to graph container in createGraph()

    const container = this.containerEl.children[1];
    container.addClass('mind-map-view-container');
    container.empty();
    container.appendChild(this.graphContainer);
    
    // (container as HTMLElement).focus();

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
      actionsContainer.appendChild(this.toggleLabelButton);
    }

    container.setAttribute('tabindex', '0');
    (container as HTMLElement).focus();
    this.registerDomEvent(container as HTMLElement, 'keypress', (ev: KeyboardEvent) => this.keyPressHandler(ev));
    this.registerDomEvent(window, 'keypress', (ev: KeyboardEvent) => this.keyPressHandler(ev));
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
    if (this.simulation.nodes.length !== 0) {
      this.simulation.stop();
    }
  }

  onResize() {
    this.width = this.graphContainer.clientWidth;
    this.height = this.graphContainer.clientHeight;
    if (this.simulation.nodes.length !== 0) {
      this.svg.attr("viewBox", [-this.width / 2, -this.height / 2, this.width, this.height]);
      this.zoom = this.zoom.extent([[-this.width / 2, -this.height / 2], [this.width / 2, this.height / 2]]);
      this.focusNodes();
    }
  }

  keyPressHandler(event: KeyboardEvent) {
    switch (event.key) {
      case '[':
        this.minFontSize = Math.max(6, this.minFontSize - 2);
        this.nodes.forEach(node => {
          this.labelAnchors[node.index!].style.fontSize = fontSize(this.minFontSize * this.transform.k, this.minFontSize * this.maxFontScale * this.transform.k, node.level, "px");
        });
        console.log("minFontSize:", this.minFontSize);
        break;
      case ']':
        this.minFontSize += 2;
        this.nodes.forEach(node => this.labelAnchors[node.index!].style.fontSize = fontSize(this.minFontSize * this.transform.k, this.minFontSize * this.maxFontScale * this.transform.k, node.level, "px"));
        console.log("minFontSize:", this.minFontSize);
        break;
    }
    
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
    console.log("loadMindMap(): noteList", noteList);
    const studyMindMap = {
      title: mindMap.title, 
      id: file.path + ":" + mindMap.title,
      fsrs: fsrs(mindMap.studySettings), 
    };
    this.mindMaps.push(studyMindMap);
    const offset = this.notes.length;
    this.notes.push(...noteList.notes);
    
	  const vault = plugin.app.vault;
    let layoutNodes: LayoutNode[] = [];
    const layoutFilePath = "anastomosis-layouts\\" + file.path;
    const layoutFile = vault.getFileByPath(layoutFilePath);
    if (layoutFile) {
      const yaml = await vault.cachedRead(layoutFile);
      layoutNodes = parseYaml(yaml).nodes;
    }
    const presetLayout = layoutNodes.length > 0;

    // add central node (title)
    let centreNode = {} as Node;
    let content = document.createElement('span');
    content.textContent = mindMap.title;
    content.addClass('mind-map-label-title');
    centreNode = {
      id: studyMindMap.id,
      content, 
      hidden: content, 
      collideRadius: Math.sqrt(mindMap.title.length) * fontSize(this.minFontSize, this.maxFontScale, 0), 
      level: 0,
      listNumber: 0, 
      linksTo: [], 
      linksFrom: [], 
      mindMap: studyMindMap, 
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
    console.log("loadMindMap() ordered lists:", orderedLists)
    for (let list of orderedLists) {
      if (list.nodeIds.some(id => id === undefined)) {
        console.log("loadMindMap() Error: list entry missing.", list);
        return;
      }
    }

    // populate nodes and links
    const now = new Date();
    noteList.notes.forEach((_, i) => {
      const note = this.notes[offset + i];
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
        parentId = list!.nodeIds[listNumber - 2];
      }

      const level = path.length - 1;
      if (newNode) { // only add unique nodes
        const { content, hidden } = formatContent(document, note.content, this.viewImage);
        const node: Node = {
          id, 
          content, 
          hidden,
          collideRadius: collideRadius(note.content), 
          level, 
          listNumber, 
          linksTo: [], 
          linksFrom: [], 
          mindMap: studyMindMap, 
        };
        if (presetLayout) {
          const layoutNode = layoutNodes.find(node => node.id === id);
          if (layoutNode) {
            node.x = layoutNode.x;
            node.y = layoutNode.y;
          }
        }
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
      });
    });

    this.links.forEach((link, i) => {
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

    console.log("loadMindMap() nodes:", this.nodes);
    console.log("loadMindMap() links:", this.links);

    this.createGraph();
  }

  async createGraph() {
    this.graphContainer.empty();

    this.graphContainer.appendChild(this.labelContainer);
    this.graphContainer.appendChild(this.ratingInterfaceAnchor);

    this.simulation = d3.forceSimulation<Node>(this.nodes)
      .force('link', d3.forceLink<Node, Link>(this.links).id(d => d.id))
      .force('collide', d3.forceCollide().radius(d => (d as Node).collideRadius * this.minFontSize * 0.75).strength(0.05))
      .force('center', d3.forceCenter())
      // .force('x', d3.forceX().strength(0.005))
      // .force('y', d3.forceY().strength(0.005))
      .force('charge', d3.forceManyBody().strength(-30).distanceMin(120))
      .alpha(INITIAL_ALPHA)
      .alphaDecay(INITIAL_ALPHADECAY)
      .alphaMin(MIN_ALPHA)
      .on('tick', () => this.updateGraph());

    // console.log("createGraph() links", this.links);

    this.width = this.sized ? this.graphContainer.clientWidth : 800;
    this.height = this.sized ? this.graphContainer.clientHeight : 600;
    this.svg = d3.select(this.graphContainer)
      .append("svg")
      .attr("width", "100%")
      .attr("height", "100%")
      // .attr("viewBox", [-this.width / 2, -this.height / 2, this.width, this.height])
      .attr("viewBox", [-this.width / 2, -this.height / 2, this.width, this.height])
      .on('click', () => this.handleBackgroundClick());
    
    this.link = this.svg.append('g')
      .selectAll<SVGLineElement, Link>('line')
      .data(this.links)
      .join('line')
        .attr('id', d => d.index!)
        // .attr('stroke', d => d.card ? cardStateColours[d.card.state] : (d.level == -1 ? "gray" : colour(d.level)))
        // .attr('stroke', d => d.level == -1 ? "gray" : colour(d.level))
        .attr('stroke', d => linkStroke(this.viewMode, d))
        // .attr('stroke-dasharray', d => d.card ? STROKE_DASHARRAYS[d.card.state] : "")
        .attr('stroke-dasharray', d => linkStrokeDasharray(this.viewMode, d))
        .attr('stroke-width', 3);

    this.node = this.svg.append('g')
      .selectAll<SVGCircleElement, Node>('circle')
      .data(this.nodes)
      .join('circle')
        .attr('id', d => d.id)
        .attr('nodeIndex', d => d.index!)
        .attr('fill', d => nodeFill(this.viewMode, d, this.links))
        .attr('r', d => nodeRadius(d))
        .attr("stroke", "white")
        .attr("stroke-width", 0)
      .on('click', (event: any, node: Node) => {
        event.stopPropagation();
        this.handleNodeClick(event, node);
      })
      .call(d3.drag<SVGCircleElement, Node>()
        .on('start', (event, d) => {
            if (this.viewMode != ViewMode.Arrange) return;
            if (d.level == 0) return;
            if (!event.active) this.simulation.alpha(DRAG_ALPHA).alphaDecay(0).restart();
            d.fx = d.x ? d.x : null;
            d.fy = d.y ? d.y : null;
        })
        .on('drag', (event, d) => {
            if (this.viewMode != ViewMode.Arrange) return;
            if (d.level == 0) return;
            const k = this.transform.k;
            d.fx = d.x! + event.dx / k / xStretch;
            d.fy = d.y! + event.dy / k;
        })
        .on('end', (event, d) => {
            if (!event.active) this.simulation.alphaTarget(0).alphaDecay(DRAG_ALPHADECAY);
            d.fx = d.level == 0 ? 0 : null;
            d.fy = d.level == 0 ? 0 : null;
        })
      );

    this.labelContainer.empty();
    this.labels = [];
    this.labelAnchors = [];
    for (const node of this.nodes) {
      const anchor = document.createElement('div');
      anchor.addClass("mind-map-label-anchor");
      const label = document.createElement('span');
      label.addClass("mind-map-label");
      label.append(node.content);
      // label.textContent = node.content;
      anchor.style.fontSize = fontSize(this.minFontSize, this.minFontSize * this.maxFontScale, node.level);
      // anchor.style.width = `${Math.sqrt(node.content.textContent.length) * 1.33}em`;
      anchor.style.width = `${Math.sqrt(node.content.textContent.length) * xStretch}em`;
      anchor.appendChild(label);
      this.labels.push(label);
      this.labelAnchors.push(anchor);
      this.labelContainer.appendChild(anchor);
    }

    this.zoom = d3.zoom<SVGSVGElement, unknown>()
      .extent([[-this.width / 2, -this.height / 2], [this.width / 2, this.height / 2]])
      .scaleExtent(SCALE_EXTENT)
      .on("zoom", (event) => this.zoomed(event));
    this.svg.call(this.zoom);

    if (!this.sized) {
      this.onResize();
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
          console.log("handleNodeClick() Study");
          if (!this.interactableNodes.contains(node)) {
            console.log("studyNodeInteract() node not interactable");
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
    this.cardPreview = node.mindMap.fsrs.repeat(card, this.now);
    this.selectedNode = node;
    this.interactableNodes.remove(node);
    this.interactableLinks.remove(link);

    const nodeSvg = this.node.filter((_, i) => i == node.index);
    nodeSvg.attr('stroke-width', 0);
    // this.labels[node.index].show();
    this.labels[node.index!].replaceChildren(node.content);
    this.showRatingInterface(event, node);
  }

  showRatingInterface(event: any, node: Node) {
    const x = node.x! * xStretch;
    const y = node.y!;
    this.ratingInterfaceOffset = this.labels[node.index!].clientHeight / 2 + 10;
    console.log("showRatingInterface() offset:", this.ratingInterfaceOffset);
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
    if (this.interactableNodes.length == 0) this.goToNextNode();
  }

  updateGraph() {
    console.log("updateGraph()");
    if (this.simulationRunning) {
      this.simulation.alphaTarget(INITIAL_ALPHA);
    }
    // Update positions on each tick
    // this.simulation.nodes(this.nodes);
    // (this.simulation.force('link') as d3.ForceLink<Node, Link>).links(this.links);

    this.link
      .attr('x1', d => (d.source as Node).x! * xStretch)
      .attr('y1', d => (d.source as Node).y!)
      .attr('x2', d => (d.target as Node).x! * xStretch)
      .attr('y2', d => (d.target as Node).y!);

    this.node
      .attr('cx', d => d.x! * xStretch)
      .attr('cy', d => d.y!)
      .each((d, i) => {
        const k = this.transform.k;
        const tx = d.x! * xStretch * k;
        const ty = d.y! * k;
        this.labelAnchors[i].style.left = tx.toString() + "px";
        this.labelAnchors[i].style.top = ty + "px";
      });
    
    if (this.simulation.alpha() < MIN_ALPHA) this.saveLayout();
  }

  async saveLayout() {
    let id: string;
    let x: number;
    let y: number;
    const layout = {} as MindMapLayout;
    layout.mindMaps = this.mindMaps.map(mindMap => mindMap.id);
    layout.nodes = [];
    for (const node of this.nodes) {
      id = node.id;
      x = Math.round(node.x!);
      y = Math.round(node.y!);
      layout.nodes.push({ id, x, y });
    }

    // save to layout file
  }

  zoomed(event: d3.D3ZoomEvent<SVGSVGElement, unknown>) {
    this.transform = {
      x: event.transform.x, 
      y: event.transform.y, 
      k: event.transform.k, 
    }

    const transform = event.transform.toString();
    const x = event.transform.x;
    const y = event.transform.y;
    const k = event.transform.k;

    this.node
      .attr("transform", transform)
      .attr("stroke-width", (d, i) => /* this.interactableNodes.contains(i) ? 1 : */ 0)
      .each((d, i) => {
        const tx = d.x! * xStretch * k;
        const ty = d.y! * k;
        this.labelAnchors[i].style.left = tx.toString() + "px";
        this.labelAnchors[i].style.top = ty + "px";
        // this.labelAnchors[i].style.fontSize = fontSize(this.minFontSize * k, this.minFontSize * this.maxFontScale * k, d.level);
      });
      
    this.link
      .attr("transform", transform);
      // .attr("stroke-width", 2 / k);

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
      this.labels.forEach(label => label.show());
    } else {
      this.labels.forEach(label => label.hide());
    }
  }

  updateVisibility(nodes?: Node[]) {
    if (!nodes) {
      this.node.attr('opacity', "100%");
      this.link.attr('opacity', "100%");
      this.labels.forEach(label => {
        label.style.opacity = "100%";
        label.show()
      });
      return;
    }

    if (this.viewMode == ViewMode.Navigate) {
      this.node.attr('opacity', d => nodes.contains(d) ? "100%" : "25%");
      this.link.attr('opacity', d => {
        const containsTarget = nodes.contains(d.target as Node);
        const containsSource = nodes.contains(d.source as Node);
        return containsTarget && containsSource ? "100%" : "25%";
      });
      this.labels.forEach((label, i) => {
        label.style.opacity = nodes.some(node => node.index == i) ? "100%" : "25%";
        if (this.showLabels) label.show();
      });
    } else if (this.viewMode == ViewMode.Study) {
      this.node.attr('opacity', d => {
        if (nodes.contains(d)) {
          if (this.interactableNodes.contains(d) || nodes[0] == d) {
            return "100%";
          } else {
            return "50%";
          }
        } else {
          return "25%";
        }
      });
      this.link.attr('opacity', d => {
        const containsTarget = nodes.contains(d.target as Node);
        const containsSource = nodes.contains(d.source as Node);
        if (containsTarget && containsSource) {
          if (this.interactableLinks.contains(d)) {
            return "100%";
          } else {
            return "50%";
          }
        } else {
          return "25%";
        }
      });
      this.labels.forEach((label, i) => {
        let opacity = "";
        if (nodes.some(node => node.index == i)) {
          if (this.showLabels) label.show();
          if (nodes.some(node => node.index == i) || nodes[0] == this.nodes[i]) { // node can be clicked or is the parent
            opacity = "100%";
          } else { // node can not be clicked
            opacity = "75%";
          }
        } else {
          label.hide();
        }
        label.style.opacity = opacity;
      });
    }
  }

  changeViewMode(mode?: ViewMode) {
    let buttonText = "";
    this.stopSimulation();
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
          this.goToNextNode();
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
    this.node.attr('stroke-width', 0);
    this.link.attr('stroke', d => linkStroke(this.viewMode, d));
    this.link.attr('stroke-dasharray', d => linkStrokeDasharray(this.viewMode, d));
    if (this.viewMode == ViewMode.Study) {
      const hiddenNodes = new Array(this.nodes.length).fill(false);
      this.links.forEach(link => {
        if (!link.reviewed) hiddenNodes[(link.target as Node).index!] = true;
      });
      this.labels.forEach((label, i) => {
        const node = this.nodes[i];
        const text = hiddenNodes[i] ? node.hidden : node.content;
        label.replaceChildren(text);
      });
    } else {
      this.labels.forEach((label, i) => label.replaceChildren(this.nodes[i].content));
    }
  }

  toggleSimulation() {
    this.simulationRunning = !this.simulationRunning;
    if (this.simulationRunning) {
      this.simulationButton.textContent = "Stop simulation";
      this.simulation.alpha(INITIAL_ALPHA).restart();
    } else {
      this.simulationButton.textContent = "Run simulation";
      this.simulation.alphaTarget(0).alphaDecay(INITIAL_ALPHADECAY);
    }
  }

  stopSimulation() {
    this.simulationButton.textContent = "Run simulation";
    this.simulation.alphaTarget(0).alphaDecay(INITIAL_ALPHADECAY);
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
    const nodes = relatedNodes(this.links, parent, 0, 1); // select immediate children
    nodes.shift(); // only children
    const links = this.links.filter(link => link.note.card) // has card
                            .filter(link => link.parent == parent) // card is from the parent
                            .filter(link => !link.reviewed); // not reviewed yet
    // console.log("setInteractable(): links:", links.map(link => link));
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

  goToNextNode() {
    this.updateDue();
    const linksDue = this.links.filter(link => link.note.card && !link.reviewed); // links with unreviewed cards
    const nodes = linksDue.map(link => link.target as Node);

    if (nodes.length == 0) {
      new Notice("No notes due", 0);
      console.log("no notes due");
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
    console.log("goToNextNode() parent:", parent);
  }

  viewImage(url: string) {

  }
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

function linkStroke(mode: ViewMode, link: Link): string {
  const base = link.level == -1 ? "gray" : colour(link.level);
  // if (mode == ViewMode.Study) {
  //   if (link.card) return cardStateColours[link.card.state];
  // }
  return base;
}

function linkStrokeDasharray(mode: ViewMode, link: Link): string {
  if (mode == ViewMode.Study) {
    if (link.note.card) {
      if (!link.reviewed) return "8 4";
    }
  }
  return "";
}

function fontSize(min: number, max: number, level: number, unit?: string): any {
  const d = max - min;
  const size = (Math.round((d / (level + 1) + min) * 2) * 0.5);
  return unit ? size.toString() + unit : size;
}

function collideRadius(text: string): number {
  // console.log("collideRadius()", text, Math.sqrt(text.length)); 
  return Math.sqrt(text.length);
}