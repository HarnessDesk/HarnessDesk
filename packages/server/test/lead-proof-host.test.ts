import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadAgentDesk } from './fixtures/lead-agent-desk.js'

const LINES = [{ text: 'The note is there', need: 'check', check: 'note' }, { text: 'Only the note changed', need: 'files', paths: ['note.txt'] },
  { text: 'Anyone can read it', need: 'opinion' }, { text: 'It looks right', need: 'look' }]

test('finished work is reported line by line: the desk checks it, another agent reads it, and a line left undone says so', { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({
    workers: [{ match: 'Another agent says this work is finished', steps: [{ say: 'line-3: yes, it is one short sentence.' }] },
      { match: 'Halve the note', steps: [{ run: 'echo half > note.txt; echo extra > other.txt' }, { wait: 300 }, { say: 'All done!' }] },
      { match: 'note', steps: [{ run: 'echo hello > note.txt' }, { wait: 300 }, { say: 'All done!' }] }],
    turns: [
      [{ call: 'chat_start', input: { text: 'Write the note', lines: [{ text: 'The note is there', need: 'check', check: 'nonsense' }] } },
        { call: 'chat_start', input: { text: 'Write the note', lines: LINES } }, { say: 'It is being written.' }],
      [{ say: 'One of four is shown so far.' }], [{ call: 'chat_start', input: { text: 'Halve the note', lines: LINES } }, { say: 'It is being done.' }], [{ call: 'work_check', input: { id: 'work-2', line: 'line-2' } }, { say: 'It is not done.' }]],
    script: `
      const { execFileSync } = await import('node:child_process'), { mkdirSync } = await import('node:fs'), { CodexRuntime } = await import(process.env.HD_CODEX)
      const git = (...args) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: project, encoding: 'utf8' })
      git('init', '-q'); mkdirSync(join(project, '.harnessdesk'))
      writeFileSync(join(project, '.harnessdesk/checks.yml'), 'note: { run: grep -q hello note.txt }'); git('add', '-A'); git('commit', '-qm', 'First')
      await desk.call('workspace/open', { path: project })
      // Another vendor's agent, as the desk sees it: one with a brand of its own that can be held read-only.
      class Reader extends CodexRuntime { get info() { const info = super.info; return { ...info, presentation: { ...info.presentation, brand: 'reader' } } } }
      desk.register(new Reader({ id: 'reader', name: 'Reader', binaryPath: process.env.HD_FAKE, codexHome: join(stateDir, 'reader'), env: { FAKE_CODEX_MANAGER: '' } }))
      const card = async id => (await desk.call('lead/work/list', { state: 'all' })).items.find(one => one.id === id)
      const proof = async id => (await card(id)).proof
      // Each line's mark, and whether it is about the files as they are now; or why there is none.
      const seen = async id => { const { lines, version } = await proof(id); return lines.map(line => line.mark ? [line.mark.kind, line.mark.passed ?? line.mark.yes ?? null, line.mark.version === version] : line.why ?? null) }
      await ask('Write the note')
      out.first = await until(async () => (await card('work-1'))?.proof?.lines[2].mark) && await seen('work-1')
      await until(() => turns() >= 2); await settled()
      const question = await desk.call('lead/work/approve', { id: 'work-1', line: 'line-1' }).then(() => null, error => ({ code: error.wireCode, data: error.wireData }))
      out.question = [question.code, question.data.check.run, typeof question.data.digest]
      out.stale = await codes(() => desk.call('lead/work/approve', { id: 'work-1', line: 'line-1', seen: 'rm -rf x', digest: question.data.digest, folder: question.data.cwd }))
      out.elsewhere = await codes(() => desk.call('lead/work/approve', { id: 'work-1', line: 'line-1', seen: question.data.check.run, digest: question.data.digest, folder: '/work/other' }))
      const proved = await desk.call('lead/work/approve', { id: 'work-1', line: 'line-1', seen: question.data.check.run, digest: question.data.digest, folder: question.data.cwd })
      out.proved = proved.card.proof.lines[0].mark
      await desk.call('lead/work/judge', { id: 'work-1', line: 'line-4', say: 'checked' })
      out.all = await seen('work-1')
      // The next piece of work leaves things undone, and its agent says it is finished all the same.
      writeFileSync(join(project, 'note.txt'), ''); git('add', '-A'); git('commit', '-qm', 'Second')
      await ask('Now halve the note')
      out.half = await until(async () => (await card('work-2'))?.proof?.lines[1].mark) && await until(async () => !(await proof('work-2')).lines.some(line => line.running)) && await seen('work-2')
      await until(() => turns() >= 4); await settled()
      out.reason = (await thread()).waitReason
      out.audit = (await desk.call('audit/query', {})).filter(entry => entry.kind === 'consult').map(entry => [entry.agent, entry.outcome])
    `,
  })
  const news = heard.filter(entry => entry.event === 'turn').map(entry => String(entry['text']))
  const answers = heard.filter(entry => entry.event === 'answer').map(entry => JSON.stringify(entry['result']))
  assert.match(answers[0]!, /This project.s checks: note/, 'a check the project does not have is corrected, and nothing starts')
  assert.deepEqual(out['first'], ['Approve the check note on the computer first.', ['files', true, true], ['opinion', true, true], null])
  const report = news.find(text => /shows 1 of 4/.test(text))!
  assert.ok(report, 'the lines are known before the Lead is told that the work ended')
  assert.match(report, /line-1 "The note is there": not shown: "Approve the check note/); assert.match(report, /line-3 .*opinion of "Codex": yes/); assert.match(report, /line-4 .*not shown: it is for the person to look at/)
  assert.deepEqual(out['question'], ['checkUnseen', 'grep -q hello note.txt', 'string']); assert.equal(out['stale'], 'checkUnseen', 'another command is not what was shown'); assert.equal(out['elsewhere'], 'checkUnseen', 'nor is another folder')
  assert.equal(out['proved'].passed, true)
  assert.deepEqual(out['all'], [['check', true, true], ['files', true, true], ['opinion', true, true], ['person', null, true]])
  assert.deepEqual(out['half'], [['check', false, true], ['files', false, true], 'Another line is not right yet, so no agent was asked.', null], 'an agent’s "all done" shows nothing')
  assert.ok(news.some(text => /shows 0 of 4[\s\S]*line-1 [^\n]*NOT done: the check "note" failed[\s\S]*line-2 [^\n]*NOT done: also changed "other.txt"/.test(text)))
  assert.deepEqual(out['audit'], [['reader', 'answered']], 'one reading was spent, on the work that was right')
  assert.equal(out['reason'], null)
})
