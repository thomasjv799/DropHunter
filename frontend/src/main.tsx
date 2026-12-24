import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { applyTheme, getTheme } from "./lib/hooks.ts";
import "./styles.css";

applyTheme(getTheme());
createRoot(document.getElementById("root")!).render(<App />);
