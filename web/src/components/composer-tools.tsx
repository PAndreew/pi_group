/**
 * A slot for tools beside the composer; empty for now. The app's menu items live in the menu
 * drawer (menu-drawer.tsx), each opening its surface (the modals live in SurfaceDialogs).
 */
export function ComposerTools(_props: {
  sessionKey?: string
  folder?: string
  onInsert?: (text: string) => void
}) {
  return null
}
