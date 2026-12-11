// space-anchor with 30 anchors alive: the shown one and 29 of other spaces, never shown. The shown one is
// left for another space for a minute while its agent finishes, then shown again. The cost is the
// board processes all anchors start together.
import { make } from "./space-anchor.mjs";

export default make("space", 29);
