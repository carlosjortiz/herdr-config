// Any text file: editable source with syntax colors and line numbers. A file cut to its
// head (too long) or on another machine stays read-only.
import { languageOf } from "../kinds.js";
import { readLongText, codeState, codeView, carryEditor, goToLine } from "./text.js";
import { wrapButton } from "./controls.js";

export default {
  id: "code",
  async load(file, env, previous) {
    const { text, cut, disk } = await readLongText(file, env.on), language = languageOf(file);
    const editor = carryEditor(previous, text, disk) ?? codeState(text, language, cut || env.on ? null : { file, disk });
    return { text, language, editor };
  },
  goTo: (state, line, env, cx) => goToLine(state.editor, line, env.size.height, cx),
  toolbar: (state) => wrapButton(state),
  render: (state) => codeView(state.editor),
  release: (state) => state.editor?.release(),
};
