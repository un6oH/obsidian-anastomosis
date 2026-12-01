import { Editor, MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from 'obsidian';
import { createAnastomosisViewPlugin } from './view-plugin';
import { VIEW_TYPE_MIND_MAP, MindMapView } from './mind-map-view';
import { Settings, Warning, NoteGroup, MindMap, Note, WarningType, NoteList } from './types';
import { errorTagOpen, errorTagClose, generateNoteString, parseListItem, listItemRegex, errorTagRegex, parseMapTag, generateMapString, endMapTagPattern, mapTagRegex } from './helpers';
import { ErrorViewerModal, MapSettingsEditorModal, MindMapCreatorModal, ViewMindMapModal } from './modals';
import { createMindMapDecorationStateField, createMindMapRangesStateField } from './state-field';
import { createEmptyCard } from 'ts-fsrs';

const DEFAULT_SETTINGS = {
	// layouts: [], 
}

export default class AnastomosisPlugin extends Plugin {
	settings: Settings = {} as Settings;
	mindMapView: MindMapView = {} as MindMapView;

	async onload() {
		console.log("plugin loaded.");

		await this.loadSettings().then(() => {
			// if (this.settings.layouts.length > 0) {
			// 	const paths = this.settings.layouts.map((layout) => layout.path);
			// 	// console.log("Loaded saved layouts for:", paths);
			// } else {
			// 	// console.log("No saved layouts");
			// }
		});

		const mindMapRanges = createMindMapRangesStateField(/* (hasMindMap: boolean) => this.processMindMapFrontMatter(hasMindMap) */)
		let mindMapDecorations = createMindMapDecorationStateField(
			this.app, 
			mindMapRanges, 
			(line: number, match: RegExpExecArray) => changeMapSettings(this, line, match), 
			(start: number, end: number) => updateNotes(this, start, end),
			(start: number, end: number) => updateNotes(this, start, end, true)
		);

		this.registerEditorExtension([
			createAnastomosisViewPlugin(this.app, mindMapRanges), 
			mindMapDecorations,
			mindMapRanges, 
		]);

		this.registerView(
			VIEW_TYPE_MIND_MAP, 
			(leaf) => new MindMapView(leaf)
		);

		// Add a command to create a mindmap template
		this.addCommand({
			id: 'mindmapeditor-create-mindmap-template', 
			name: 'Create new mind map', 
			editorCallback: (editor: Editor) => {
				new MindMapCreatorModal(this.app, editor.getSelection().replace('\n', ' '), (map: MindMap) => {
					const from = editor.getCursor('from');
					const to = editor.getCursor('to');
					const text = `${generateMapString(map)}\n\n${endMapTagPattern}`;
					// editor.replaceSelection(text);
					editor.replaceRange(text, from, to);
					const pos = editor.getCursor();
					editor.setCursor({
						line: pos.line - 1,
						ch: 0
					});
				}).open();
			}
		});
	}

	onunload() {}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<Settings>,
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

function getActiveMarkdownView(plugin: Plugin): MarkdownView | null {
	return plugin.app.workspace.getActiveViewOfType(MarkdownView);
}

function getEditor(plugin: Plugin): Editor | null {
	const markdownView = getActiveMarkdownView(plugin);
	if (!markdownView) {
		console.log("No active MarkdownView");
		return null;
	}
	return markdownView.editor;
}

function changeMapSettings(plugin: AnastomosisPlugin, line: number, match: RegExpExecArray) {
	const editor = getEditor(plugin);
	if (!editor) {
		console.log("changeMapSettings(): could not find editor");
		return;
	}
	const mindMap = parseMapTag(match[1]);
	if (!mindMap) {
		new Notice("Anastomosis: Mind map is not properly defined.");
		console.log("changeMapSettings(): mind map is improperly defined.");
		return;
	}
	const indices = (match as any).indices;
	new MapSettingsEditorModal(plugin.app, editor, mindMap, indices, line).open();
}

// input: editor, start line, end line (end of doc or )
// output list of items within range of the mind map tag
function buildNoteList(editor: Editor, start: number, end: number): NoteList {
	const listItems: Note[] = [];
  const groups: NoteGroup[] = [];
	const warnings: Warning[] = [];
	const createGroup = (item: Note, index: number) => {
		groups.push({
			content: item.content.toLowerCase(), 
			id: item.id,
			indices: [index],
			ref: index,
		});
	};
	for (let l = start + 1; l < end; l++) {
		const line = editor.getLine(l);
		const match = listItemRegex.exec(line);
		if (!match) continue;
		
		const item = parseListItem(match);
		item.line = l;
		item.indices = (match as any).indices;
		listItems.push(item);

		// grouping by id
		if (item.id === "" || (!item.study && !item.id)) continue;

		const index = listItems.length - 1;
		const content = item.content.toLowerCase();
		
		if (item.id !== undefined) { // all notes with an id tag get linked
			const group = groups.find(group => group.id === item.id);

			// no matching id
			if (!group) { 
				createGroup(item, index);
			} else {
				// check if there is a content conflict
				if (content) {
					const groupContent = group.content;
					if (groupContent !== undefined) { 
						if (groupContent === "") { // first instance of tag was empty
							group.content = content; // set the content
						} else if (groupContent !== content) {
							group.content = undefined; // set undefined to flag conflict
						}
					} // leave undefined as there is a conflict
				}
				group.indices.push(index);
			}
		} else {
			// find group with the same content and is accepting more members
			const group = groups.find((group) => group.id === undefined && group.content! === content);
			if (!group) { // no valid groups found
				createGroup(item, index);
			} else {
				group.indices.push(index);
			}
		}
	}

	// reprocess groups
	groups.forEach((group, g) => {
		if (group.indices.length == 1) {
			// check if the group does not have a label
			if (group.content === "") { 
				warnings.push({ 
					group,
					type: WarningType.ContentNotDefined
				});
			}
			// don't need reprocessing for single-member groups
			return;
		}

		// check if multiple notes have children
		let parents: number[] = [];
		group.indices.forEach(index => {
			const item = listItems[index];
			const itemBelow = listItems[index + 1];
			if (!itemBelow) return;
			if (itemBelow.level > item.level || 
					itemBelow.level == item.level && itemBelow.listNumber == item.listNumber + 1) {
				parents.push(index);
				group.ref = index;
			}
		});
		// multiple nodes with children
		// need to resolve due to ambiguity
		if (parents.length > 1) { 
			warnings.push({
				group, 
				type: WarningType.LinkConflict
			});
			return;
		}

		if (group.id) { // id defined; check for content errors
			let warningType: WarningType | undefined;
			if (group.content === "") {
				warningType = WarningType.ContentNotDefined;
			} else if (group.content == undefined) {
				warningType = WarningType.ContentConflict;
			}
			if (warningType) {
				warnings.push({
					group,
					type: warningType
				});
			}
		} else { // assign id to content group and make sure notes have content
			let newId = group.content!.replace(/[^a-zA-Z0-9]/g, '');
			// console.log("processNotes() assigning")
			if (groups.findIndex(group => group.id === newId) != -1) { // id is taken
				let suffix = 1;
				while(groups.findIndex(group => group.id === newId + suffix) != -1) suffix++; // add a valid copy number
				group.id = newId + suffix;
			} else {
				group.id = newId;
			}
			group.indices.forEach(index => {
				listItems[index].id = newId;
				listItems[index].content = listItems[group.ref].content;
			});
		}
	});

	return {notes: listItems, groups, warnings};
}

function removeErrorTags(editor: Editor, start: number, end: number) {
	for (let l = start + 1; l < end; l++) {
		const line = editor.getLine(l);
		const match = errorTagRegex.exec(line);

		if (!match) continue;

		const indices: number[][] = (match as any).indices;
		const from = indices[0][0];
		const to = indices[0][1];

		editor.replaceRange(
			"", 
			{ line: l, ch: from },
			{ line: l, ch: to }
		);
	}
}

function addErrorTags(editor: Editor, noteList: NoteList) {
	noteList.warnings.forEach(warning => {
		const { group, type } = warning;
		group.indices.map(i => noteList.notes[i].line!).forEach(line => {
			const text = editor.getLine(line);
			editor.replaceRange(
				`${errorTagOpen}${type}${errorTagClose}`, 
				{ line, ch: text.length }
			);
		});
	});
}

// function checkNotes(editor: Editor, app: App, start: number, end: number, applyOption: 'update' | 'view', callback: () => void): NoteList | null {
// 	removeErrorTags(editor, start, end);
// 	const noteList = buildNoteList(editor, start, end);
// 	if (noteList.warnings.length > 0) {
// 		addErrorTags(editor, noteList);
// 		new ErrorViewerModal(app, editor, noteList, applyOption, callback).open();
// 		return null;
// 	}
// 	return noteList;
// }

function updateNotes(plugin: AnastomosisPlugin, start: number, end: number, view = false) {
	const editor = getEditor(plugin);
	if (!editor) {
		console.log("updateNotes(): could not find editor");
		return;
	}
	removeErrorTags(editor, start, end);
	const noteList = buildNoteList(editor, start, end);
	if (noteList.warnings.length > 0) {
		addErrorTags(editor, noteList);
		new ErrorViewerModal(plugin.app, editor, noteList, view ? 'view' : 'update', () => updateNotes(plugin, start, end, view)).open();
		return;
	}

	let updates = 0;
	for (let newItem of noteList.notes) {
		if (newItem.study && !newItem.card) {
			newItem.card = createEmptyCard();
		}

		const line = newItem.line!;
		const text = editor.getLine(line);
		const match = listItemRegex.exec(text);
		if (!match) {
			console.log("updateNotes(): No list item at line", line);
			continue;
		}
		const oldItem = parseListItem(match);
		if (oldItem.content !== newItem.content ||
				oldItem.id !== newItem.id ||
				(oldItem.card == undefined) != (newItem.card == undefined)
		) {
			const indices = (match as any).indices;
			const start = indices[3][0]; // start of content
			const end = indices[0][1]; // end of line	
			editor.replaceRange(
				generateNoteString(newItem), 
				{ line: line, ch: start },
				{ line: line, ch: end }
			);
			updates++;
		}
	}

	updates ? new Notice(`Anastomosis: Updated ${updates} notes`) : new Notice(`Anastomosis: No updates.`);

	if (view) {
		viewMindMap(plugin, start, end);
	}
}

async function viewMindMap(plugin: AnastomosisPlugin, start: number, end: number) {
	const editor = getEditor(plugin);
	if (!editor) {
		console.log("viewMindMap(): could not find editor");
		return;
	}
	const noteList = buildNoteList(editor, start, end);

	const header = mapTagRegex.exec(editor.getLine(start));
	if (!header) {
		console.log("viewMindMap(): header not found at start");
		return;
	}
	const mindMap = parseMapTag(header[1]);
	if (!mindMap) {
		console.log("viewMindMap(): header does not contain valid mind map");
		return;
	}
	const file = plugin.app.workspace.activeEditor?.file;
	if (!file) {
		console.log("openMindMapView(): could not get file");
		return;
	}

	new ViewMindMapModal(plugin, mindMap, file, noteList.notes, () => openMindMapView(plugin, mindMap, file, noteList)).open();
}

async function openMindMapView(plugin: AnastomosisPlugin, mindMap: MindMap, file: TFile, noteList: NoteList) {
	const workspace = plugin.app.workspace;
	let leaf: WorkspaceLeaf | null = null;
	const leaves = workspace.getLeavesOfType(VIEW_TYPE_MIND_MAP);
	if (leaves.length > 0) {
		// A leaf with our view already exists, use that
		console.log("studyMindMap() leaf with view exists");
		leaf = leaves[0];
	} else {
		// Our view could not be found in the workspace, create a new leaf
		console.log("studyMindMap() leaf with view does not exist");
		leaf = workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_MIND_MAP, active: true });
	}

	await workspace.revealLeaf(leaf);
	const view = leaf.view as MindMapView;
	view.loadMindMap(plugin, mindMap, file, noteList);
};