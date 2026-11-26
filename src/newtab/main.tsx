import { render } from "preact";
import { App } from "./App";
import "./styles.css";

document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = chrome.i18n.getMessage("appName") || "Bookmark5";
render(<App />, document.getElementById("app")!);
