import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(6000)
  const base = process.env.TEST_URL || 'http://127.0.0.1:15173'
  const general = { id: 'general', name: 'General', folder: '', links: [], general: true, memberIds: [] }
  const beezy = { id: 'beezy', name: 'Beezy', folder: 'beezy', links: [], canManage: true, canInviteRemote: true, memberIds: [] }
  const invite = { id: 'invite-1', projectId: 'replica', host: 'host.example:10443', projectName: 'Beezy', inviter: 'andris', invitee: 'Berci', access: 'read', history: 'none' }
  let received, accepted = false, guest = false
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    let data = { sessions: [], jobs: [], applets: [], harnesses: [], models: [], watches: [], resources: [], commands: [], tools: [] }
    if (path === '/api/auth/me') data = { user: { id: '1', username: guest ? 'Berci' : 'andris', role: guest ? 'member' : 'admin' } }
    else if (path === '/api/tenants') data = { active: 'work', tenants: [{ id: 'work', name: 'Work' }] }
    else if (path === '/api/projects') data = { projects: guest ? [general, ...(accepted ? [{ ...beezy, id: 'replica', canInviteRemote: false }] : [])] : [general, beezy] }
    else if (path === '/api/projects/moves') data = { moves: [] }
    else if (path === '/api/chats') data = { chats: [] }
    else if (path === '/api/users/directory') data = { users: [{ id: '2', username: 'berci' }] }
    else if (path === '/api/projects/beezy/federation/invite') { received = route.request().postDataJSON(); data = { inviteId: 'invite-1' } }
    else if (path === '/api/federation/invites') data = { invites: guest && !accepted ? [invite] : [] }
    else if (path === '/api/federation/invites/invite-1/accept') { accepted = true; data = { projectId: 'replica' } }
    else if (path === '/api/agents') data = { mine: [], others: [] }
    return route.fulfill({ json: data })
  })
  await page.goto(base)
  await page.getByRole('button', { name: 'Switch project: General' }).click()
  await page.getByRole('menuitem', { name: 'Beezy', exact: true }).click()
  await page.getByRole('button', { name: 'Switch project: Beezy' }).click()
  await page.getByRole('menuitem', { name: /Share project/ }).click()
  const share = page.getByRole('dialog', { name: /Share project/ })
  await share.getByRole('checkbox', { name: 'berci' }).waitFor()
  await share.getByLabel('Invite an account on another server').fill('Berci@remote.example:8443')
  await share.getByRole('button', { name: 'Send invite' }).click()
  await page.getByText('Invite sent to the other server').waitFor()
  assert.deepEqual(received, { member: 'Berci@remote.example:8443', access: 'read', history: 'none' })
  assert.ok(await share.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'sharing controls fit on mobile')
  guest = true
  await page.reload()
  await page.getByRole('button', { name: 'Switch project: General' }).click()
  await page.getByRole('menuitem', { name: 'Project invitations (1)' }).click()
  const inbox = page.getByRole('dialog', { name: 'Project invitations' })
  await inbox.getByText('Read only · No history').waitFor()
  await inbox.getByRole('button', { name: 'Accept', exact: true }).click()
  await inbox.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Switch project: Beezy' }).waitFor()
  assert.equal(accepted, true)
  console.log('PASS: send a no-history invite from Share, accept as a member, and switch to the replica')
} finally { await browser.close() }
