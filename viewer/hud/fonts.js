// Typefaces that ship with the page, so every creator has the same choices
// without installing anything. All SIL Open Font License, via Fontsource; the
// browser only downloads a face once it is picked or previewed.

import "@fontsource/michroma/latin-400.css";
import "@fontsource/orbitron/latin-400.css";
import "@fontsource/orbitron/latin-700.css";
import "@fontsource/orbitron/latin-900.css";
import "@fontsource/share-tech-mono/latin-400.css";
import "@fontsource/rajdhani/latin-400.css";
import "@fontsource/rajdhani/latin-700.css";
import "@fontsource/bebas-neue/latin-400.css";
import "@fontsource/russo-one/latin-400.css";
import "@fontsource/oxanium/latin-400.css";
import "@fontsource/oxanium/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400-italic.css";
import "@fontsource/jetbrains-mono/latin-700-italic.css";
import "@fontsource/exo-2/latin-400.css";
import "@fontsource/exo-2/latin-700.css";
import "@fontsource/exo-2/latin-900.css";
import "@fontsource/exo-2/latin-400-italic.css";
import "@fontsource/exo-2/latin-700-italic.css";
import "@fontsource/exo-2/latin-900-italic.css";
import "@fontsource/chakra-petch/latin-400.css";
import "@fontsource/chakra-petch/latin-700.css";
import "@fontsource/chakra-petch/latin-400-italic.css";
import "@fontsource/chakra-petch/latin-700-italic.css";

/** In picker order. `family` is what goes into settings.fontFamily. */
export const FONT_STYLES = [
  { family: "", label: "Default" },
  { family: "Michroma", label: "Wide" },
  { family: "Orbitron", label: "Sci-fi" },
  { family: "Share Tech Mono", label: "Digital" },
  { family: "Rajdhani", label: "Condensed" },
  { family: "Bebas Neue", label: "Tall" },
  { family: "Russo One", label: "Heavy" },
  { family: "Oxanium", label: "Squared" },
  { family: "Chakra Petch", label: "Angular" },
  { family: "Exo 2", label: "Sporty" },
  { family: "JetBrains Mono", label: "Mono" },
];
