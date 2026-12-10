import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MessageBody } from '../../src/components/message-body'
import { MentionComposer } from '../../src/components/mention-composer'
import { VaultDialog } from '../../src/components/vault-dialog'
import { ProjectsProvider } from '../../src/lib/projects'
import '../../src/index.css'
import { useAppViewport } from '../../src/hooks/use-app-viewport'
function Fixture() {
  const [value, setValue] = useState('')
  const [folder, setFolder] = useState<string>()
  const [submitted, setSubmitted] = useState('')
  const params = new URLSearchParams(location.search)
  useAppViewport()
  if (params.has('vault')) return <ProjectsProvider><VaultDialog open onOpenChange={() => {}} /></ProjectsProvider>
  return <><div style={{ position: 'fixed', top: 'var(--app-top, 0px)', height: 'var(--app-height, 100dvh)', width: '100%', display: 'flex', flexDirection: 'column' }}><header style={{ height: 48, flexShrink: 0 }}>Navbar</header><main style={{ marginTop: 'auto' }}><MentionComposer hash={params.has('session') ? 'session' : 'folder'} value={value} onChange={setValue} folderSelection={{ value: folder, onChange: setFolder }} onSubmit={({ text }) => { setSubmitted(text); setValue('') }} /></main></div><output>{value}</output><div data-sent><MessageBody text={submitted} /></div></>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
