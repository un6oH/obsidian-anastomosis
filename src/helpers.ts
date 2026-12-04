import { generatorParameters, createEmptyCard, FSRSParameters, Card, State } from "ts-fsrs";
import { Note, MindMap } from "./types";
import { interpolateRainbow, style } from "d3";
import { setIcon } from "obsidian";

// any list delimiter with a non-whitespace character
export const listItemPattern = "(\\t*)(\\d+\\. |- )(.+(?:\\S))";
export const listItemRegex = RegExp(listItemPattern, 'd');

export const cardTagOpen = "%%card";
export const cardTagClose = "%%";
export const cardTagPattern = `${cardTagOpen}(.*?)${cardTagClose}`;
export const cardTagRegex = RegExp(cardTagPattern, 'd');

// [1] tabs; [2] list delimiter; [3] content; [4] id tag; [5] id; [6] card
export const notePattern = `^(\\t*)(\\d+\\. |- )(.*?)(#(\\w*))?\\s*${cardTagOpen}(.*?)${cardTagClose}`;
export const noteRegex = RegExp(notePattern, 'd');

export const idTagPattern = "#(\\w*)$";
export const idTagRegex = RegExp(idTagPattern, 'd');

export const mapTagOpen = "%%anastomosis";
export const mapTagClose = "%%";
export const mapTagPattern = `${mapTagOpen}(.+)${mapTagClose}`;
export const mapTagRegex = RegExp(mapTagPattern, 'd');

export const endMapTagPattern = `%%anastomosis%%`;
export const endMapTagRegex = RegExp(endMapTagPattern, 'd');

export const imagePattern = `\\!\\[\\[(.*?\\.png)(\\|\\d+)?\\]\\]`;
export const imageRegex = RegExp(imagePattern, 'd');

export const infoPattern = "^\\(.*\\)$";
export const infoRegex = RegExp(infoPattern);

export const errorTagOpen = "%%error";
export const errorTagClose = "%%";
export const errorTagPattern = `${errorTagOpen}(?<type>\\d*)${errorTagClose}`;
export const errorTagRegex = RegExp(errorTagPattern, 'd');
// [1]: type

export const errorPattern = `^.*(?<tag>${errorTagOpen}(?<type>\\d*)${errorTagClose})$`
export const errorRegex = RegExp(errorPattern, 'md');
// [1]: tag
// [2]: type

export function parseNumberArray(array: string): number[] {
  const splitString = array.split(',');
  return splitString.map((str) => parseFloat(str));
}

// parses map tag
export function parseMapTag(text: string): MindMap | null {
	const parameters = text.trim().split(';');
	if (parameters.length < 7) {
		console.log("parseMapTag() tag does not contain all parameters.", parameters);
		return null;
	}

	const maximum_interval = parseFloat(parameters[3]);
	if (isNaN(maximum_interval)) {
		console.log("parseMapTag() maximum interval not defined.", parameters);
		return null;
	}
	const request_retention = parseFloat(parameters[4]);
	if (isNaN(request_retention)) {
		console.log("parseMapTag() target retention not defined.", parameters);
		return null;
	}

	const props: Partial<FSRSParameters> = {
		enable_fuzz: parameters[1] === "true", 
		enable_short_term: parameters[2] === "true", 
		maximum_interval,
		request_retention,
		w: parameters[6] !== "" ? parseNumberArray(parameters[6]) : undefined, 
	};
	return { 
		title: parameters[0] ? parameters[0] : "Untitled",
		studySettings: generatorParameters(props),
	};
}

export function canStudy(content: string): boolean {
	let study = true;
	if (/^\(.*\)$/.test(content)) { // info note
		study = false;
	} else if (/:$/.test(content) && !/{.*}/.test(content)) { // relation with no cloze
		study = false;
	}
	return study;
}

// input: string that matched with listItemRegex
export function parseListItem(match: RegExpExecArray): Note {
	let level = match[1].length;
	let listNumber = parseListNumber(match[2]);

	// all text after list delimiter
	// +/- #idtag
	// +/- %%card%% tag
	let content = match[3].trim();
	let cardTagMatch = cardTagRegex.exec(content);
	let card;
	if (cardTagMatch) {
		card = parseCard(cardTagMatch[1]);
		content = content.slice(0, cardTagMatch.index).trim();
	}
	let idTagMatch = idTagRegex.exec(content);
	let id = undefined;
	if (idTagMatch) {
		id = idTagMatch[1];
		content = content.slice(0, idTagMatch.index).trim();
	}
	let study = canStudy(content);
	
	return { level, listNumber, content, study, id, card, line: undefined, indices: undefined };
}

export function parseNote(match: RegExpExecArray): Note {
	let level = match[1].length;
	let listNumber = parseListNumber(match[2]);
	let content = match[3].trim();
	let study = canStudy(content);
	let id = match[4] ? match[5].trim() : undefined;
	let card = parseCard(match[6]);
	
	return { level, listNumber, content, study, id, card, line: undefined, indices: undefined };
}

export function parseListNumber(str: string): number {
	const parse = parseFloat(str);
	return isNaN(parse) ? 0 : parse;
}

// parse parameters in card tag
export function parseCard(tag: string): Card | undefined {
	const props = tag.split(';');
	if (props.length < 9 || props.some((value, i) => value === "" && i != 8)) {
		console.log("parseCard(): card does not contain all parameters.", tag);
		return undefined;
	}

	const card = {
		due: new Date(props[0]),
    stability: parseFloat(props[1]),
    difficulty: parseFloat(props[2]),
    elapsed_days: parseFloat(props[3]),
    scheduled_days: parseFloat(props[4]),
    reps: parseFloat(props[5]),
    lapses: parseFloat(props[6]),
    state: parseFloat(props[7]),
    last_review: props[8] ? new Date(props[8]) : undefined,
	};
	if ([ card.stability, card.difficulty, card.elapsed_days, card.scheduled_days, card.reps, card.reps, card.lapses, card.state ].some(value => isNaN(value))) {
		console.log("parseCard(): some properties not defined.");
		return undefined;
	}
	return card;
}

const NOTE_ID_MAX_LENGTH = 16;
export function toNoteID(str: string, title: boolean = false): string {
	const imageRegex = RegExp(imagePattern, 'g');
	let imageMatch;
	const images: string[] = [];
	while((imageMatch = imageRegex.exec(str)) !== null) {
		images.push(imageMatch[1]);
	}
	let text = str.split(RegExp(`\\!\\[\\[.*?\\.png(?:\\|\\d+)?\\]\\]`));
	
	let result = "";
	text.forEach((t, i) => {
		let lower = t.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
		if (lower.length > NOTE_ID_MAX_LENGTH) {
			let short = "";
			for (let i = 0; short.length < NOTE_ID_MAX_LENGTH; i += (lower.length - 1) / NOTE_ID_MAX_LENGTH) {
				short += lower.charAt(Math.round(i));
			}
			result += short;
		} else {
			result += lower;
		}
		result += images[i] ?? "";
	});
	return result;
}

export function generateCardString(card: Card, includeTags = true): string {
	let tag = includeTags ? cardTagOpen : "";
	const data = [
		card.due.toISOString(),
		card.stability.toString(),
		card.difficulty.toString(),
		card.elapsed_days.toString(),
		card.scheduled_days.toString(),
		card.reps.toString(),
		card.lapses.toString(),
		card.state.toString(), 
		card.last_review ? card.last_review.toISOString() : ""
	];
	data.forEach((str, i) => tag += str + (i < 8 ? ';' : ""));
	tag += includeTags ? cardTagClose : "";
	return tag;
}

export function generateNoteString(note: Note): string {
	let str = note.content;
	if (note.id !== undefined) {
		str += " #" + note.id;
	}
	if (note.card) {
		str += " " + generateCardString(note.card, true);
	}
	return str;
}

// creates map tag
export function generateMapString(mindMap: MindMap, includeTags = true): string {
	const propStrings: string[] = [
		mindMap.title,
		mindMap.studySettings.enable_fuzz.toString(), 
		mindMap.studySettings.enable_short_term.toString(), 
		mindMap.studySettings.maximum_interval.toString(),
		mindMap.studySettings.request_retention.toString(), 
		mindMap.studySettings.w.join(','), 
		"",
	];
	let string = propStrings.join(';') 

	if (includeTags)
		string = mapTagOpen + string + mapTagClose;

	return string;
}

interface TextFragment {
	text: string,
	hidden: boolean;
	image: boolean;
	fragments: TextFragment[], 
}
export function formatContent(document: Document, text: string, viewImageCallback: (url: string) => void): { content: HTMLElement, hidden: HTMLElement } {
	const fragments: TextFragment[] = [];
	let infoMatch = infoRegex.exec(text);
	if (infoMatch) { // - (lorem ipsum) %%card%%
		fragments.push({
			text, 
			hidden: false, 
			image: false, 
			fragments: [{
				text, 
				hidden: false, 
				image: false,
				fragments: [], 
			}]
		});
	} else {
		let colonMatch = RegExp(`.+:\\s*`).exec(text);
		if (colonMatch) { // - lorem: ipsum %%card...%% OR - lorem ipsum: %%card%%
			let before = colonMatch[0];
			fragments.push({
				text: before, 
				hidden: false,
				image: false,  
				fragments: []
			});
			let after = text.slice(before.length); // 
			if (after) fragments.push({
				text: after, 
				hidden: true,
				image: false,  
				fragments: [] 
			});
		} else { // - lorem ipsum %%card...%%
			fragments.push({
				text: text, 
				hidden: true,
				image: false,
				fragments: []
			});
		}
		
		// find clozes
		fragments.forEach((parentFragment) => {
			let text = parentFragment.text;
			if (!text) return;

			const clozeRegex = /{(.*?)}/g;
			let clozeMatch;
			let prevLastIndex = 0;
			while ((clozeMatch = clozeRegex.exec(text)) !== null) {
				parentFragment.hidden = false; // do not hide if there are clozes
				if (clozeMatch.index > prevLastIndex) { // add text before the match to the fragment list
					parentFragment.fragments.push({
						text: text.slice(prevLastIndex, clozeMatch.index), 
						hidden: false,
						image: false,
						fragments: []
					});
				}
				parentFragment.fragments.push({
					text: clozeMatch[1], 
					hidden: true,
					image: false,
					fragments: [] 
				});
				prevLastIndex = clozeRegex.lastIndex;
			}
			if (prevLastIndex < text.length) { // add last fragment
				parentFragment.fragments.push({
					text: text.slice(prevLastIndex), 
					hidden: parentFragment.hidden,
					image: false,
					fragments: []
				});
				// console.log("added tail fragment:", text.slice(prevLastIndex), prevLastIndex, text.length);
			}
		});
	}

	// check for images in each subfragment
	fragments.forEach((fragment) => {
		fragment.fragments.forEach((subFragment) => {
			let imageMatch;
			let prevLastIndex = 0;
			let text = subFragment.text;
			const imageRegex = RegExp(imagePattern, 'g');
			const hidden = subFragment.hidden
			while ((imageMatch = imageRegex.exec(text)) !== null) {
				if (imageMatch.index > prevLastIndex) { // add text before the match to the fragment list
					subFragment.fragments.push({
						text: text.slice(prevLastIndex, imageMatch.index), 
						hidden, // hidden if the parent fragment is hidden
						image: false,
						fragments: []
					});
				}
				subFragment.fragments.push({
					text: imageMatch[1], // set the text to the image url 
					hidden,
					image: true,
					fragments: []
				});
				prevLastIndex = imageRegex.lastIndex;
			}
			if (prevLastIndex < text.length) { // add last fragment
				subFragment.fragments.push({
					text: text.slice(prevLastIndex), 
					hidden,
					image: false,
					fragments: []
				});
				// console.log("added tail fragment:", text.slice(prevLastIndex), prevLastIndex, text.length);
			}
		});
	});
	
  const revealedLabel = document.createElement('span');
  revealedLabel.addClass("label-content");
  const hiddenLabel = document.createElement('span');
  hiddenLabel.addClass("label-hidden");
	const hiddenText = "[ . . . ]"
	const populate = (fragment: TextFragment, parentHidden: boolean) => {
		if (fragment.fragments.length > 0) {
			// condense all fragments within a hidden fragment to one box
			if (fragment.hidden && !parentHidden) {
				let hiddenFragment = document.createElement('span');
				hiddenFragment.textContent = hiddenText;
				hiddenFragment.addClass('fragment-hidden');
				hiddenLabel.appendChild(hiddenFragment);
			}
			// recursively populate content
			fragment.fragments.forEach(f => populate(f, fragment.hidden)); 
		} else { // terminal fragment; add the formatted text
			// revealed content
			let contentFragment = document.createElement('span');
			let hiddenFragment = document.createElement('span');
			if (fragment.image) {
				const imageButton = createEl('button');
				// imageButton.textContent = "[image]";
				setIcon(imageButton, 'image');
				imageButton.onclick = () => viewImageCallback(fragment.text);
				contentFragment.append(imageButton.cloneNode(true));
				contentFragment.addClass("fragment-image");
				if (!parentHidden) {
					if (fragment.hidden) {
						hiddenFragment.append(imageButton.cloneNode(true));
						hiddenFragment.addClass('fragment-image')
						hiddenFragment.addClass('fragment-image-disabled')
					} else {
						hiddenFragment.append(imageButton.cloneNode(true));
						hiddenFragment.addClass('fragment-image')
					}
				}
			} else {
				contentFragment.textContent = fragment.text;
				if (!parentHidden) {
					hiddenFragment.textContent = fragment.hidden ? hiddenText : fragment.text;
					hiddenFragment.addClass(fragment.hidden ? 'fragment-hidden' : 'fragment-normal');
				}
			}
			contentFragment.addClass(fragment.hidden ? 'fragment-revealed' : 'fragment-normal');
			revealedLabel.appendChild(contentFragment);
			hiddenLabel.appendChild(hiddenFragment);
		}
	}
	fragments.forEach(fragment => populate(fragment, false));

	// console.log(text, fragments);
  return { content: revealedLabel, hidden: hiddenLabel };
}

export const COLOUR_DIVISIONS = 8;
export const colourSet = new Array(COLOUR_DIVISIONS).fill(0).map((_, i) => interpolateRainbow(i / COLOUR_DIVISIONS));
export function colour(t: number) {
	return colourSet[t % COLOUR_DIVISIONS];
}
const cardStateColours: string[] = [];
cardStateColours[State.Learning] = "#F87171";
cardStateColours[State.New] = "#93C5FD";
cardStateColours[State.Review] = "#22C55E";
cardStateColours[State.Relearning] = "#F87171";
export { cardStateColours };