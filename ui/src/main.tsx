import { render } from "@solidjs/web";
import "./themes.css";
import "./styles.css";
import { App } from "./routes";
import { applyTheme } from "./theme";
import { installTrustedTypes } from "./trusted-types";

installTrustedTypes();
applyTheme();
render(() => <App />, document.getElementById("root")!);
