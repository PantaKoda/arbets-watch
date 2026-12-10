import { render } from "@solidjs/web";
import "./styles.css";
import { App } from "./App";
import { installTrustedTypes } from "./trusted-types";

installTrustedTypes();
render(() => <App />, document.getElementById("root")!);
