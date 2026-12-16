import { createRoot } from "react-dom/client"
import TerminalDialog from "../../src/components/terminal-dialog"
import "../../src/index.css"

createRoot(document.getElementById("root")!).render(
  <TerminalDialog sessionKey="fixture" title="Clipboard test shell" open onOpenChange={() => {}} />,
)
