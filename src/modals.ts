import { EditorView } from '@codemirror/view';
import { App, ButtonComponent, Editor, EditorPosition, Modal, Setting, SuggestModal, TextComponent, ToggleComponent } from 'obsidian';
import { createEmptyCard, generatorParameters, State } from 'ts-fsrs';
import { ListItem, MindMap, Note, NoteGroup, NoteList, WarningType } from './types';
import { parseNumberArray, generateMapString, parseListItem, canStudy, generateNoteString, cardTagOpen, cardTagClose, parseNote } from './helpers';
import AnastomosisPlugin from './main';

export class MindMapCreatorModal extends Modal {
	constructor(app: App, title: string, editorCallback: (map: MindMap) => void) {
		super(app);

		this.setTitle("Create a mind map");
		const map: MindMap = {
			title: title ? title : "Untitled",
			// separateHeadings: false, 
			// crosslink: true, 
			studySettings: generatorParameters(),
			notes: [],
			groups: []
		}

		new Setting(this.contentEl)
			.setName("Title")
			.addText((text) => text
				.setValue(title)
				.onChange((value) => {
					map.title = value;
				}));
		new Setting(this.contentEl)
			.setName("Desired retention")
			.addText((text) => text
				.setPlaceholder(map.studySettings.request_retention.toString())
				.onChange((value) => {
					let v = parseFloat(value);
					if (v) map.studySettings.request_retention = v;
				}));
		new Setting(this.contentEl)
			.setName("Maximum interval")
			.addText((text) => text
				.setPlaceholder(map.studySettings.maximum_interval.toString())
				.onChange((value) => {
					let v = parseFloat(value);
					if (v) map.studySettings.maximum_interval = v;
				}));
		new Setting(this.contentEl)
			.setName("Parameters")
			.addText((text) => text
				.setPlaceholder(map.studySettings.w.toString())
				.onChange((value) => {
					let v = parseNumberArray(value);
					if (v) map.studySettings.w = v;
				}));
		new Setting(this.contentEl)
			.setName("Enable fuzz")
			.addText((text) => text
				.setPlaceholder(map.studySettings.enable_fuzz.toString())
				.onChange((value) => {
					let v = value === "true";
					if (v) map.studySettings.enable_fuzz = v;
				}));
		new Setting(this.contentEl)
			.setName("Enable short term")
			.addText((text) => text
				.setPlaceholder(map.studySettings.enable_short_term.toString())
				.onChange((value) => {
					let v = value === "true";
					if (v) map.studySettings.enable_short_term = v;
				}));
		new Setting(this.contentEl)
			.addButton((btn) => btn
				.setButtonText("Create")
				.onClick(() => {
					this.close();
					editorCallback(map);
				})
			)
	}
}

export class ViewMindMapModal extends Modal {
	constructor(plugin: AnastomosisPlugin, editor: Editor, mindMap: MindMap) {
		super(plugin.app);

		this.setTitle("Study " + mindMap.title);

		let newCount = 0, learningCount = 0, reviewCount = 0;
		mindMap.notes.forEach((note) => {
			if (!note.card) return;
			switch (note.card.state) {
				case State.New: newCount++; break;
				case State.Learning || State.Relearning: learningCount++; break;
				case State.Review: reviewCount++; break;
			}
		});

		new Setting(this.contentEl)
			.setHeading()
			.setName("Progress:");

		new Setting(this.contentEl)
			.setName("New:")
			.addText((text) => text
				.setValue(newCount.toString())
				.setDisabled(true)
			);

		new Setting(this.contentEl)
			.setName("Learning:")
			.addText((text) => text
				.setValue(learningCount.toString())
				.setDisabled(true)
			);

		new Setting(this.contentEl)
			.setName("To Review:")
			.addText((text) => text
				.setValue(reviewCount.toString())
				.setDisabled(true)
			);

		new Setting(this.contentEl)
			.setHeading()
			.setName("Settings:");

		new Setting(this.contentEl)
			.addButton((button) => button
				.setButtonText("Update")
				.onClick(() => {
					// new UpdateNotesModal(plugin.app, editor).open();
					// update notes
				}))
			.addButton((button) => button
				.setButtonText("Let's go!")
				.onClick(() => {
					plugin.openMindMapView(mindMap);
					this.close();
				}));
	}
}

export class MapSettingsEditorModal extends Modal {
	// start and end of tag
	constructor(app: App, editor: Editor, mindMap: MindMap, indices: number[][], line: number) {
		super(app);
		this.setTitle("Mind Map Settings");

		new Setting(this.contentEl)
			.setName("Title")
			.addText(text =>
				text
					.setPlaceholder(mindMap.title)
					.setValue(mindMap.title)
					.onChange((value) => {
						mindMap.title = value;
					})
			);

		new Setting(this.contentEl)
			.setName('Enable fuzz')
			.setDesc("Allow due dates to spread out over time")
			.addToggle((toggle) => toggle
				.setValue(mindMap.studySettings.enable_fuzz)
				.onChange((value) => mindMap.studySettings.enable_fuzz = value)
			);
		new Setting(this.contentEl)
			.setName('Enable short term')
			.addToggle((toggle) => toggle
				.setValue(mindMap.studySettings.enable_short_term)
				.onChange((value) => mindMap.studySettings.enable_short_term = value)
			);
		new Setting(this.contentEl)
			.setName('Maximum interval (days)')
			.addText((text) =>
				text.setPlaceholder(mindMap.studySettings.maximum_interval.toString()).onChange((value) => {
					mindMap.studySettings.maximum_interval = parseFloat(value);
				}));
		new Setting(this.contentEl)
			.setName('Target retention')
			.setDesc("Proportion of notes you want to remember at each session.")
			.addText((text) =>
				text.setPlaceholder(mindMap.studySettings.request_retention.toString()).onChange((value) => {
					mindMap.studySettings.request_retention = parseFloat(value);
				}));

		new Setting(this.contentEl)
			.addButton((btn) => {
				btn
					.setButtonText('OK')
					.onClick(() => {
						this.updateSettings(editor, mindMap, line, indices[1][0], indices[1][1]);
						this.close();
					})
			});
	}

	updateSettings(editor: Editor, mindMap: MindMap, line: number, from: number, to: number) {
		editor.replaceRange(
			generateMapString(mindMap, false),
			{ line: line, ch: from },
			{ line: line, ch: to }
		)
	}
}

// Called from note widget. Specifies start and end indices of text within widget
export class NoteEditorModal extends Modal {
	constructor(app: App, view: EditorView, note: Note, noteMatch: RegExpExecArray, updateCallback: (note: Note) => void) {
		super(app);
		const card = note.card!;
		const newNote = parseNote(noteMatch);

		let contentField: TextComponent;
		let unlinkToggle: ToggleComponent;
		let idField: TextComponent;
		let studyToggle: ToggleComponent;
		let applyChangesButton: ButtonComponent;

		let title = "Edit Note: ";
		title += note.content;
		this.setTitle(title);

		// displays path
		const pathDisplay = new Setting(this.contentEl)
			.setDesc("show path here");

		// settings
		new Setting(this.contentEl)
			.setName("Content")
			// .setDesc("Warning: changing content may disconnect linked notes")
			.addText((text) =>
				contentField = text
					.setPlaceholder(note.content)
					.setValue(note.content)
					.onChange((value) => {
						const content = value.trim();
						if (content === "") {
							applyChangesButton.setDisabled(note.id ? true : false);
							newNote.content = "";
						} else {
							const study = canStudy(content);
							studyToggle.setValue(study);
							applyChangesButton.setDisabled(false);
							newNote.content = content;
						}
					}
					))
			.addButton((button) =>
				button
					.setButtonText("Reset")
					.onClick(() => {
						contentField.setValue(note.content);
						newNote.content = note.content;
						studyToggle.setValue(note.study);
						// update the path display
						// update the card display
					})
			)

		new Setting(this.contentEl)
			.setName("Force unlink")
			.setDesc("Node will not merge with similar nodes")
			.addToggle((toggle) =>
				unlinkToggle = toggle
					.setValue(note.id === "") // blank # means force unlink
					.onChange((unlink) => {
						if (unlink) {
							newNote.id = "";
							idField.setPlaceholder("linking disabled").setValue("");
						} else {
							newNote.id = note.id ?? undefined;
							let newText = note.id ?? "";
							idField.setPlaceholder(newText).setValue(newText);
						}
						idField.setDisabled(unlink);
					})
			);

		new Setting(this.contentEl)
			.setName('ID')
			.setDesc("Add a new tag or search existing tags. Letters and numbers only")
			.addText((text) =>
				idField = text
					.setPlaceholder(note.id === "" ? "linking disabled" : (note.id ? note.id : ""))
					.setValue(note.id ? note.id : "")
					.setDisabled(note.id === "")
					.onChange((value) => {
						let validId = value.replace(/[^a-zA-Z0-9]/, '');
						idField.setValue(validId);
						if (validId === "") {
							newNote.id = undefined;
							if (note.content === "") {
								applyChangesButton.setDisabled(true);
							}
						} else {
							applyChangesButton.setDisabled(false);
							newNote.id = validId;
						}
					})
			)
			.addButton((button) => button
				.setButtonText("Clear")
				.onClick(() => {
					idField.setValue("");
					newNote.id = undefined;
				})
			)
			.addButton((button) => button
				.setButtonText("Search")
				.onClick(() => {
					new IdSuggestModal(app, view, note.content, 
						(referenceNote: Note) => {
							unlinkToggle.setValue(false);
							idField.setValue(referenceNote.id!);
						}
					).open();
				})
			);

		// toggle to select studyable
		const studySetting = new Setting(this.contentEl)
			.setName('Studyable')
			.addToggle((toggle) =>
				studyToggle = toggle
					.setValue(note.card ? true : false)
					.onChange((study) => {
						newNote.study = study;
						if (study) {
							note.card = note.card ? note.card : createEmptyCard();
							studySetting.setDesc("");
							applyChangesButton.setButtonText("Apply changes");
							unlockCardSettings();
						} else {
							note.card = undefined;
							studySetting.setDesc("Incorrect format to be studied. The card will be deleted.");
							applyChangesButton.setButtonText("Delete card");
							lockCardSettings();
						}
					})
					.setDisabled(true)
			);

		let dueDateSetting: Setting;
		dueDateSetting = new Setting(this.contentEl)
			.setName('Due date')
			.addText((text) =>
				text.setValue(card.due.toString()).onChange((value) => {
					let newDate = new Date(value);
					if (newDate.valueOf()) card.due = newDate;
				})
			);

		// card params
		const info = new DocumentFragment();
		info.append(
			createEl('p', { text: `Stability: ${card.stability.toString()}` }),
			createEl('p', { text: `Difficulty: ${card.difficulty.toString()}` }),
			createEl('p', { text: `Elapsed days: ${card.elapsed_days.toString()}` }),
			createEl('p', { text: `Scheduled days: ${card.scheduled_days.toString()}` }),
			createEl('p', { text: `Reps: ${card.reps.toString()}` }),
			createEl('p', { text: `Lapses: ${card.lapses.toString()}` }),
			createEl('p', { text: `State: ${State[card.state]}` }),
			createEl('p', { text: `Last Reviewed: ${card.last_review ? card.last_review.toString() : "Not studied yet"}` }),
		)
		new Setting(this.contentEl)
			.setName("Other card information")
			.setHeading()
			.setDesc(info);

		const unlockCardSettings = () => {
			dueDateSetting.setDisabled(false);
		}
		const lockCardSettings = () => {
			dueDateSetting.setDisabled(true);
		}

		new Setting(this.contentEl)
			.addButton(btn =>
				btn
					.setButtonText('Dismiss changes')
					.onClick(() => this.close())
			)
			.addButton(btn =>
				applyChangesButton = btn
					.setButtonText('Apply changes')
					.onClick(() => {
						this.close();
						updateCallback(newNote);
					})
			);
	}
}

class IdSuggestModal extends SuggestModal<ListItem> {
	callback: (item: ListItem) => void;
	items: ListItem[];
	defaultQuery: string;
	constructor(app: App, view: EditorView, defaultQuery: string, callback: (note: Note) => void) {
		super(app)
		this.callback = callback;
		this.items = [];
		// this.paths = [];
		this.defaultQuery = defaultQuery;

		const tagRegex = RegExp(`(\\t*)(\\d+. |- )(.*?)(#\\w+)(${cardTagOpen}.*?${cardTagClose})?`, 'd');
		for (let line of view.state.doc.iterLines()) {
			const match = tagRegex.exec(line);
			if (match) {
				if (match[5]) {
					match[3] += match[4] + match[5];
				}
				this.items.push(parseListItem(match));
			}
		}
	}

	getSuggestions(query: string): ListItem[] {
		let q = query ? query : this.defaultQuery;
		q = q.toLowerCase();
		return this.items.filter((item) =>
			item.content.toLowerCase().includes(q) ||
			item.id && item.id.toLowerCase().includes(q)
		);
	}

	renderSuggestion(item: ListItem, el: HTMLElement): void {
		el.createEl('div', { text: item.content + " #" + item.id + (item.study ? " + Note" : "") });
		// el.createEl('small', { text: "show path here" });
	}

	onChooseSuggestion(item: ListItem, evt: MouseEvent | KeyboardEvent): void {
		this.callback(item);
		this.close();
	}
}

function lineDescription(index: number, noteList: NoteList) {
	const item = noteList.listItems[index];
	let desc = `Line ${item.line! + 1}: `;
	desc += item.listNumber ? item.listNumber + ". " : "- ";
	desc += item.content;
	if (item.id !== undefined) desc += " #" + item.id;
	if (item.card) desc += " + Card";
	return desc;
}

export class ErrorViewerModal extends Modal {
	constructor(app: App, editor: Editor, noteList: NoteList, applyOption: 'update' | 'view', callback: () => void) {
		super(app);

		this.setTitle("Errors");

		const items = noteList.warnings.map(warning => warning.group.indices).flat().map(i => noteList.listItems[i]);
		let newItems: {
			content: string, id: string | undefined
		}[] = items.map(note => {
			return {
				content: note.content, 
				id: note.id, 
			};
		});
		let n = 0;
		noteList.warnings.forEach(warning => {
			switch(warning.type) {
				case WarningType.LinkConflict:
					new Setting(this.contentEl)
						.setHeading()
						.setName("Link conflict")
						.setDesc("Only one note with a given ID should have children. Unlink parents OR put all children under one note OR give a unique ID to each parent.");
					warning.group.indices.forEach((index) => {
						let idField: TextComponent;
						const item = noteList.listItems[index];
						let i = n;
						new Setting(this.contentEl)
							.setName(lineDescription(index, noteList))
							.addToggle((toggle) =>
								toggle
									.setValue(item.id === "") // blank # means force unlink
									.onChange((unlink) => {
										if (unlink) {
											newItems[i].id = "";
											idField.setPlaceholder("linking disabled").setValue("");
										} else {
											newItems[i].id = item.id ?? undefined;
											let newText = item.id ?? "";
											idField.setPlaceholder(newText).setValue(newText);
										}
										idField.setDisabled(unlink);
									})
							)
							.addText((text) =>
								idField = text
									.setPlaceholder(item.id === "" ? "linking disabled" : (item.id ?? ""))
									.setValue(item.id ?? "")
									.setDisabled(item.id === "")
									.onChange((value) => {
										let validId = value.replace(/[^a-zA-Z0-9]/, '');
										idField.setValue(validId);
										if (validId === "") {
											newItems[i].id = undefined;
										} else {
											newItems[i].id = validId;
										}
									})
							);
						n++;
					});
				break;
				case WarningType.ContentConflict:
					new Setting(this.contentEl)
						.setHeading()
						.setName("Content conflict")
						.setDesc("The same ID has been assigned to notes with different content. Set the notes to have the same content OR give unique IDs to different notes.");
					let m = n;
					new Setting(this.contentEl)
						.setName("Set content for all")
						.addText(text => 
							text
								.onChange((value) => {
									const content = value.trim();
									for (let i = m; i < m + warning.group.indices.length; i++) {
										newItems[i].content = content;
									}
								})
						);
					warning.group.indices.forEach((index) => {
						let idField: TextComponent;
						const item = noteList.listItems[index];
						let i = n;
						new Setting(this.contentEl)
							.setName(lineDescription(index, noteList))
							.addToggle((toggle) =>
								toggle
									.setValue(item.id === "") // blank # means force unlink
									.onChange((unlink) => {
										if (unlink) {
											newItems[i].id = "";
											idField.setPlaceholder("linking disabled").setValue("");
										} else {
											newItems[i].id = item.id ?? undefined;
											let newText = item.id ?? "";
											idField.setPlaceholder(newText).setValue(newText);
										}
										idField.setDisabled(unlink);
									})
							)
							.addText((text) =>
								idField = text
									.setPlaceholder(item.id === "" ? "linking disabled" : (item.id ?? ""))
									.setValue(item.id ?? "")
									.setDisabled(item.id === "")
									.onChange((value) => {
										let validId = value.replace(/[^a-zA-Z0-9]/, '');
										idField.setValue(validId);
										if (validId === "") {
											newItems[i].id = undefined;
										} else {
											newItems[i].id = validId;
										}
									})
							);
						n++;
					});
				break;
				case WarningType.ContentNotDefined:
					new Setting(this.contentEl)
						.setHeading()
						.setName("Content not defined")
						.setDesc("These notes have an ID but no associated content. Assign contents for these notes");
					warning.group.indices.forEach((index) => {
						let i = n;
						const item = noteList.listItems[index];
						new Setting(this.contentEl)
							.setName(lineDescription(index, noteList))
							.addText((text) =>
								text
									.onChange((value) => {
										const content = value.trim();
										newItems[i].content = content;
								})
							);
						n++;
					});
				break;
			}
		});

		new Setting(this.contentEl)
			.addButton(btn =>
				btn
					.setButtonText('Dismiss')
					.onClick(() => this.close())
			)
			.addButton(btn =>
				btn
					.setButtonText(`Apply changes and ${applyOption === 'update' ? "update cards" : "view mind map"}`)
					.onClick(() => {
						let edits: {
							replacement: string,
							from: EditorPosition,
							to: EditorPosition
						}[] = [];
						items.forEach((item, i) => {
							item.content = newItems[i].content;
							item.id = newItems[i].id;
							const line = item.line!;
							edits[i] = {
								replacement: generateNoteString(item), 
								from: { line, ch: item.indices![3][0] },
								to: { line, ch: item.indices![3][1] }
							}
						});
						edits.forEach(({replacement, from, to}) => editor.replaceRange(replacement, from, to));
						this.close();
						callback();
					})
			);
	}
}