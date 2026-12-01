import { Extension, RangeSetBuilder, StateField, Text, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";
import { endMapTagRegex, mapTagRegex, parseMapTag } from "./helpers";
import { MapMenuSpacerWidget, MapMenuWidget, MapTitleWidget } from "./widgets";
import { App } from "obsidian";

export function createMindMapDecorationStateField(
  app: App, 
  mindMapRanges: StateField<number[][]>, 
  changeMapSettingsCallback: (line: number, match: RegExpExecArray) => void,
  updateNotesCallback: (start: number, end: number) => void,
  viewMindMapCallback: (start: number, end: number) => void
): StateField<DecorationSet> {
  const buildDecorations = (doc: Text, ranges: number[][]): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    ranges.forEach(range => {
      const headerLine = doc.line(range[0] + 1);
      const headerMatch = mapTagRegex.exec(headerLine.text);
      if (!headerMatch) {
        // console.log("createMindMapDecorationStateField() buildDecorations() valid header not found.");
        return;
      }
      const mindMap = parseMapTag(headerMatch[1]);
      if (!mindMap) {
        // console.log("createMindMapDecorationStateField() buildDecorations() mind map header tag syntax error.");
        return;
      }
      const footerLine = doc.line(range[1] + 1);
      const footerMatch = endMapTagRegex.exec(footerLine.text);
      if (!footerMatch) {
        // console.log("createMindMapDecorationStateField() buildDecorations() valid footer not found.");
        return;
      }
      const start = range[0];
      const end = range[1];
      const headerFrom = headerLine.from + headerMatch.index;
      const headerTo = headerFrom + headerMatch[0].length;
      const footerFrom = footerLine.from + footerMatch.index;
      const footerTo = footerFrom + footerMatch[0].length;
      builder.add(
        headerFrom, 
        headerTo, 
        Decoration.replace({
          widget: new MapTitleWidget(mindMap.title)
        })
      );
      builder.add(
        headerTo, 
        headerTo, 
        Decoration.replace({
          widget: new MapMenuSpacerWidget()
        })
      );
      builder.add(
        headerTo, 
        headerTo, 
        Decoration.replace({
          widget: new MapMenuWidget(
            app, 
            () => changeMapSettingsCallback(start, headerMatch), 
            () => updateNotesCallback(start, end), 
            () => viewMindMapCallback(start, end),
            true
          )
        })
      );
      builder.add(
        footerFrom, 
        footerTo, 
        Decoration.replace({
          widget: new MapMenuWidget(
            app, 
            () => changeMapSettingsCallback(start, headerMatch), 
            () => updateNotesCallback(start, end), 
            () => viewMindMapCallback(start, end),
            false
          )
        })
      );
    });

    return builder.finish();
  }

  return StateField.define<DecorationSet>({
    create(state): DecorationSet {      
      const ranges = state.field(mindMapRanges);
      return buildDecorations(state.doc, ranges);
    },
    update(oldState: DecorationSet, transaction: Transaction): DecorationSet {
      if (!transaction.docChanged) {
        return oldState;
      }
      const ranges = transaction.state.field(mindMapRanges);
      return buildDecorations(transaction.newDoc, ranges);
    },
    provide(field: StateField<DecorationSet>): Extension {
      
      return EditorView.decorations.from(field);
    }
  });
}

const getRanges = (doc: Text): number[][] => {
  let ranges: (number)[][] = [];
  let l = 0;
  while (l < doc.lines) {
    const line = doc.line(l + 1).text;
    const startMatch = mapTagRegex.exec(line);
    if (startMatch) {
      ranges.push([l]);
    }
    const endMatch = endMapTagRegex.exec(line);
    if (endMatch) {
      ranges[ranges.length - 1][1] = l;
    }
    l++;
  }
  ranges = ranges.filter(range => range[0] !== undefined && range[1] !== undefined);
  // console.log(ranges);
  return ranges;
}

export const createMindMapRangesStateField = () => { 
  return StateField.define<number[][]>({
    create(state) {
      return getRanges(state.doc);
    }, 
    update(prevRanges: number[][], transaction: Transaction) {
      if (!transaction.docChanged) {
        return prevRanges;
      }
      const newRanges = getRanges(transaction.newDoc);
      return newRanges;
    },
  });
};