import assert from 'node:assert/strict'
import test from 'node:test'

import { CHAT_NAME_WIDTH, chatNameOf, isMannersOnly, tellingLine } from '../src/chat-name.js'
import { openingOf } from '../src/context-envelope.js'
import { sessionLabel } from '../src/session-label.js'

/**
 * First messages as developers write them: sloppy, long, pasted, in several languages, all made up. Each stands beside
 * the name its chat gets. Read the right-hand column as a list: would you find your chat in it?
 */
const TABLE: readonly (readonly [message: string, name: string])[] = [
  // Short already: only tidied.
  ['fix the login bug', 'Fix the login bug'],
  ['make it faster', 'Make it faster'],
  ['test', 'Test'],
  ['hi', 'Hi'],
  ['👍', '👍'],
  ['the tests are failing again', 'The tests are failing again'],
  ["it doesn't work", "It doesn't work"],
  ['wtf the sidebar is gone again???', 'Wtf the sidebar is gone again?'],
  // Greetings, manners and lead-ins go; the verb and the thing stay.
  ['Hi! Can you please fix the failing test in checkout?', 'Fix the failing test in checkout'],
  ['hey there, could you help me rename the staging bucket? thanks a lot!!', 'Rename the staging bucket'],
  ['Can you explain how the session cache works?', 'Explain how the session cache works'],
  ['ok now add tests for the retry logic in the worker', 'Add tests for the retry logic in the worker'],
  ['thanks! one more thing, the footer overlaps the cookie banner', 'The footer overlaps the cookie banner'],
  ['is there a way to run only the changed tests on CI?', 'Is there a way to run only the changed tests on CI?'],
  ['lets upgrade to node 26 and fix whatever breaks', 'Upgrade to node 26 and fix whatever breaks'],
  ['asap: prod is down, checkout returns 502', 'Prod is down, checkout returns 502'],
  ['I noticed that the total is wrong for orders in yen', 'The total is wrong for orders in yen'],
  ['I have a question about webhook retries', 'Webhook retries'],
  ['Why does `useEffect` run twice in dev mode?', 'Why does useEffect run twice in dev mode?'],
  ['no tests run on CI since friday', 'No tests run on CI since friday'],
  ['Is it possible to have two accounts at once?', 'Is it possible to have two accounts at once?'],
  ['It would be great if the search could also look inside archived chats', 'The search could also look inside archived chats'],
  ["Hi, I'm Jane. I maintain the billing service. We've been seeing duplicate invoices since Tuesday.", 'Duplicate invoices since Tuesday'],
  // Long ones: the first demand, ended where a clause ends.
  ['I want you to add a dark mode toggle to the settings page, it should remember the choice and follow the system by default', 'Add a dark mode toggle to the settings page'],
  ['So basically what I need is a way to export the monthly report as PDF, right now we only have CSV and finance keeps complaining', 'Export the monthly report as PDF'],
  ['Add a New game button to the board and wire it up to reset the score and the status line', 'Add a New game button to the board'],
  ["what's the difference between `git rebase` and `git merge` when the branch is shared", "What's the difference between git rebase"],
  ['the button on the pricing page doesnt do anything on mobile safari but works in chrome', 'The button on the pricing page doesnt do anything…'],
  ["I'm trying to deploy this to staging and it keeps saying the port is already in use", 'Deploy this to staging and it keeps saying the port'],
  ['You are a senior backend engineer. Review the payment module for race conditions and write down what you find.', 'Review the payment module for race conditions'],
  ['I have a web app with a Postgres database. When a user logs out the session row stays in the table.', 'When a user logs out the session row stays'],
  ["I'm using Postgres 16, and the migration hangs at step 3", 'The migration hangs at step 3'],
  ["why is this so slow?? I'm on a laptop and the list with ~5k rows takes 4 seconds to open", 'The list with ~5k rows takes 4 seconds to open'],
  ['In this repo, the sidebar uses a virtual list. When you scroll fast, rows go blank for a second.', 'When you scroll fast, rows go blank for a second'],
  ['Context: we ship a desktop app.\nProblem: the window opens on the wrong monitor after unplugging the other one.', 'The window opens on the wrong monitor'],
  // Issue numbers and keys.
  ['SHOP-1187: rounding is off by a cent on refunds', 'SHOP-1187: rounding is off by a cent on refunds'],
  ['Fix the flaky checkout test that only fails on Windows during the nightly run, see issue #412', 'Fix the flaky checkout test (#412)'],
  ['please fix https://github.com/acme/shop/issues/412', 'Fix #412'],
  // Links and paths: the last part.
  ['https://github.com/acme/shop/issues/412', 'shop#412'],
  ['https://github.com/acme/shop/pull/88\n\nreview this please', 'shop#88 review this'],
  ['compare https://docs.example.com/guide/webhooks with what we do in the worker', 'Compare webhooks with what we do in the worker'],
  ['https://design.example.com/file/9f8e7d6c5b4a39281706/Checkout-redesign?node-id=1', 'Checkout-redesign'],
  ['can you take a look at packages/server/src/checkout/cart.ts and tell me why the total is wrong when there is a discount', 'Why the total is wrong (cart.ts)'],
  ['/home/dev/work/shop/src/cart/index.ts this file is a mess, split it up', 'cart/index.ts this file is a mess, split it up'],
  ['refactor packages/server/src', 'Refactor server/src'],
  ['add pagination to /api/orders', 'Add pagination to /api/orders'],
  ["@src/components/Button.tsx make the focus ring match the input's", "Button.tsx make the focus ring match the input's"],
  ['C:\\work\\shop\\src\\cart.ts has a type error on line 40', 'cart.ts has a type error on line 40'],
  // Headings and lists.
  ['# Migrate billing to the new tax API\n\n## Context\nWe charge tax in three places today.', 'Migrate billing to the new tax API'],
  ['## Task\n\nMove the image resizer out of the request path', 'Move the image resizer out of the request path'],
  ['- [ ] rename OrderService to CheckoutService\n- [ ] update the imports', 'Rename OrderService to CheckoutService'],
  ['Please implement the following plan:\n\n# Offline mode\n\n1. Cache the last 50 chats\n2. Queue sends', 'Offline mode'],
  ['> The export is missing a header row\n\nfix this', 'The export is missing a header row'],
  // Pasted logs, terminals and code: the sentence around them, or what the log says.
  ['I get this when I run the e2e tests:\n\n[12:04:11] ERROR TimeoutError: locator.click: Timeout 30000ms exceeded.\n    at CheckoutPage.pay (e2e/pages/checkout.ts:88:21)\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)\n\nany idea why it only happens in CI?', 'I get this when I run the e2e tests'],
  ['```\nError: connect ECONNREFUSED 127.0.0.1:5432\n```\nthis started after I upgraded the database', 'This started after I upgraded the database'],
  ['$ git status\nOn branch main\nYour branch is ahead of \'origin/main\' by 3 commits.\n\nhow do I undo the last two commits but keep the changes', 'How do I undo the last two commits…'],
  ['fix this\n\nTypeError: Cannot read properties of undefined (reading \'items\')\n    at renderCart (cart.js:14:22)', 'TypeError: Cannot read properties of undefined'],
  ['Traceback (most recent call last):\n  File "app.py", line 12, in <module>\n    main()\nKeyError: \'customer_id\'', "KeyError: 'customer_id'"],
  ['```ts\nexport function debounce(fn, ms) {\n  let timer\n  return () => {}\n}\n```', 'export function debounce(fn, ms)'],
  ['{\n  "status": "failed",\n  "code": 402\n}\nwhy does the webhook return this?', 'Why does the webhook return this?'],
  ["import pandas as pd\ndf = pd.read_csv('orders.csv')\n\nthis is too slow for 10M rows", 'This is too slow for 10M rows'],
  ['sleep 30 && echo done', 'sleep 30 && echo done'],
  ['git log --oneline | head', 'git log --oneline | head'],
  // Chinese.
  ['你好，帮我把登录页面改成深色模式，谢谢', '把登录页面改成深色模式'],
  ['能不能帮我看一下为什么 CI 一直失败？', '为什么 CI 一直失败'],
  ['会话列表每一行都是一整句话，没有总结的标题，桌面端也有这个问题，都优化一下', '会话列表每一行都是一整句话'],
  ['我想让你把 src/payments/refund.ts 里面的重试逻辑抽出来，写成单独的模块', '把 refund.ts 里面的重试逻辑抽出来，写成单独的模块'],
  ['请你作为一个特别挑剔的开发者，把整个 App 的体验从头到尾走一遍，然后把发现的问题列出来', '把整个 App 的体验从头到尾走一遍'],
  ['这个报错怎么回事？\n\nTypeError: Cannot read properties of undefined (reading \'items\')\n    at renderCart (cart.js:14:22)', 'TypeError: Cannot read properties of undefined'],
  ['请求超时了，重试也没用', '请求超时了，重试也没用'],
  ['继续', '继续'],
  ['幫我把結帳頁面的按鈕改成綠色', '把結帳頁面的按鈕改成綠色'],
  // Japanese, Korean, Thai.
  ['ログイン画面のバリデーションを修正してください', 'ログイン画面のバリデーションを修正'],
  ['すみません、注文一覧にページネーションを追加してもらえますか？', '注文一覧にページネーションを追加'],
  ['안녕하세요, 결제 페이지 로딩이 너무 느려요. 원인을 찾아 주세요', '결제 페이지 로딩이 너무 느려요'],
  ['ช่วยแก้ปุ่มชำระเงินที่กดไม่ได้บนมือถือ', 'แก้ปุ่มชำระเงินที่กดไม่ได้บนมือถือ'],
  // Other languages with spaces.
  ['hola, puedes arreglar el error al guardar el perfil?', 'Arreglar el error al guardar el perfil'],
  ["Bonjour, peux-tu ajouter un bouton pour exporter la facture en PDF s'il te plaît ?", 'Ajouter un bouton pour exporter la facture en PDF'],
  ['Kannst du bitte die Rechnungsnummer in der Fußzeile anzeigen?', 'Die Rechnungsnummer in der Fußzeile anzeigen'],
  ['oi, preciso que você adicione filtro por data na tela de pedidos', 'Adicione filtro por data na tela de pedidos'],
  ['Привет! Почини, пожалуйста, сортировку в таблице заказов', 'Почини сортировку в таблице заказов'],
  // Right to left.
  ['مرحبا، من فضلك أصلح خطأ تسجيل الدخول في التطبيق', 'أصلح خطأ تسجيل الدخول في التطبيق'],
  ['תקן את כפתור השמירה בדף ההגדרות', 'תקן את כפתור השמירה בדף ההגדרות'],
]

/** How wide a name is drawn: a Chinese, Japanese or Korean character takes the room of two letters. */
const width = (text: string): number =>
  [...text].reduce((sum, char) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/u.test(char) ? 2 : 1), 0)

for (const [message, name] of TABLE) {
  test(`names a chat: ${JSON.stringify(message.slice(0, 60))}`, () => {
    // The way every list gets it: an adapter keeps the telling line, cut at 120, and the list names the row from that.
    assert.equal(sessionLabel({ preview: openingOf(message).slice(0, 120) }), name)
  })
}

test('a name is short, one line, and holds no word the person did not write', () => {
  for (const [message, expected] of TABLE) {
    const name = sessionLabel({ preview: openingOf(message).slice(0, 120) })
    // A few more where one word more ends the thought.
    assert.ok(width(name) <= CHAT_NAME_WIDTH + 4, `${name} is ${width(name)} wide`)
    assert.doesNotMatch(name, /[\r\n\t]|^\s|\s$/)
    const said = message.toLowerCase()
    for (const word of name.toLowerCase().split(/[\s()#…]+/).filter(Boolean)) assert.ok(said.includes(word), `${word} of ${expected}`)
  }
})

test('a home folder is never named by the account it belongs to', () => {
  assert.equal(chatNameOf('tidy up /home/jane'), 'Tidy up ~')
  assert.equal(chatNameOf('tidy up /Users/jane/, it is full'), 'Tidy up ~, it is full')
  assert.equal(chatNameOf('what is in C:\\Users\\jane\\src?'), 'What is in src?')
  assert.equal(chatNameOf('list /home/jane/Downloads'), 'List Downloads')
})

test('naming a name again leaves it as it is', () => {
  for (const [, name] of TABLE) if (!/^(?:shop#|Wtf)/.test(name)) assert.equal(chatNameOf(name), name)
})

test('the line kept for hover and search is whole, and is the one that says something', () => {
  const long = 'I want you to add a dark mode toggle to the settings page, it should remember the choice'
  assert.equal(tellingLine(long), long)
  assert.equal(tellingLine('Hi!\n\nAdd a dark mode toggle\nand test it'), 'Add a dark mode toggle')
  assert.equal(tellingLine('  \n  Fix the footer  \nmore'), 'Fix the footer')
  assert.equal(tellingLine('hello\n\nthanks'), 'hello')
  assert.equal(tellingLine(''), '')
})

test('a name somebody gave is never shortened or reworded', () => {
  const given = 'Please, can you: a name I typed myself, longer than any name the desk would make'
  assert.equal(sessionLabel({ title: given, preview: 'fix the login' }), given)
  assert.equal(sessionLabel({ title: 'hi', preview: 'fix the login' }), 'hi')
})

test('a hand-off keeps its own line, with the chat it came from named short', () => {
  assert.equal(sessionLabel({ preview: 'Handed off from Agent A — “Migrate”' }), 'Handed off from Agent A — “Migrate”')
  assert.equal(sessionLabel({ preview: 'Handed off from Agent A — “can you please migrate the orders table to the new schema and backfill it”' }),
    'Handed off from Agent A — “Migrate the orders table to the new schema”')
})

test('one long word, control characters and bidirectional overrides do no harm', () => {
  const long = chatNameOf('a'.repeat(500))
  assert.ok(width(long) <= CHAT_NAME_WIDTH)
  assert.match(long, /^a+…$/)
  assert.equal(chatNameOf('fix \u202ethe\u202c log\u0007in\u200b page'), 'Fix the login page')
  assert.equal(chatNameOf('👨‍👩‍👧 family plan'), '👨‍👩‍👧 family plan')
  assert.equal(chatNameOf('   \u200b '), '')
})

test('a preview cut in the middle of a word does not end its name with the piece', () => {
  const kept = 'please, @packages/server/src/checkout/discounts/strategies/percentage/rounding/percentage-discount.ts keeps rounding totals twice'.slice(0, 120)
  assert.match(kept, / tot$/)
  assert.equal(sessionLabel({ preview: kept }), 'percentage-discount.ts keeps rounding')
})

test('a huge paste is named quickly, by the sentence at its end', () => {
  const paste = Array.from({ length: 60_000 }, (_, at) => `2026-01-02T03:04:05.${at} INFO worker-${at} polled the queue`).join('\n')
  const started = performance.now()
  assert.equal(chatNameOf(tellingLine(`${paste}\n\nwhy does the worker poll twice a second?`)), 'Why does the worker poll twice a second?')
  chatNameOf(`${'a '.repeat(200_000)}`)
  chatNameOf(`${'(['.repeat(100_000)}`)
  chatNameOf(`${'a/'.repeat(100_000)}`)
  assert.ok(performance.now() - started < 1_000)
})

/** Asks with a limit in them, and the words that carry it. */
const LIMITED: readonly (readonly [message: string, limit: string])[] = [
  ['Delete all the old rows from the orders table except the ones from the last ninety days', 'except'],
  ['Remove the unused feature flags from the checkout config, not the ones that start with beta', 'not the ones'],
  ['Update the dependencies in the billing service to the latest version, only the ones with a security fix', 'only the ones'],
  ['Move every endpoint of the billing service to the new router but not the public webhooks', 'but not'],
  ['Restart the workers on the staging cluster tonight at ten unless the nightly import is still running', 'unless'],
  ['Rewrite the session store so that it survives a restart without touching the database schema', 'without'],
  ['Rename the settings page and all of its tabs to preferences, but leave the old links working', 'leave'],
  ['Clean up the old release branches on the remote if they are merged and older than a year', 'if they'],
  ['Move everything to the new schema other than the audit table and the two views that read it', 'other than'],
  ['Lösche alle alten Einträge aus der Tabelle mit den Bestellungen, außer denen aus diesem Jahr', 'außer'],
  ['Supprime toutes les anciennes lignes de la table des commandes, sauf celles de cette année', 'sauf'],
  ['Borra todas las filas antiguas de la tabla de pedidos del año pasado, excepto las pagadas', 'excepto'],
  ['把订单表里面所有已经过期超过三十天的旧数据全部删除，除了今年还没有付款的那些', '除了'],
  ['把首页上所有的按钮和链接的颜色都改成新的品牌蓝色，但支付页面的按钮不要动', '不要'],
  ['Delete the preview deployments that nobody has opened in the last thirty days', 'that nobody'],
]

test('a cut never hides a limit: the name holds it, or says with an ellipsis that there is more', () => {
  for (const [message, limit] of LIMITED) for (const line of [message, message.slice(0, 120)]) {
    const name = sessionLabel({ preview: line })
    assert.ok(name.includes(limit) || /…(?:[?？]|$| \()/.test(name), `${name} | ${line}`)
    assert.ok(width(name) <= CHAT_NAME_WIDTH + 4, name)
    assert.equal(chatNameOf(name), name, 'and says so again when it is named again')
  }
  // The rest of the sentence was never kept, so nobody knows whether it holds one.
  assert.match(sessionLabel({ preview: `Delete all the old rows from the orders table ${'and its copies '.repeat(10)}`.slice(0, 120) }), /…$/)
  // The next sentence, or the next line, takes something back.
  assert.equal(chatNameOf('Delete the old rows. Not the ones from this year.'), 'Delete the old rows…')
  assert.match(chatNameOf(tellingLine('Delete the old rows from the orders table\nexcept the ones from this year, which are still in use')), /…$/)
  // Nothing was held back here.
  assert.equal(chatNameOf('Move the old rows. Then run the tests.'), 'Move the old rows')
  assert.equal(chatNameOf('Add a New game button to the board and wire it up to reset the score and the status line'), 'Add a New game button to the board')
})

test('a question stays a question, however it is asked', () => {
  for (const [message, name] of [
    ['Can we delete the users table?', 'Can we delete the users table?'],
    ['Could we also drop the old index?', 'Could we also drop the old index?'],
    ['可以删除旧的表吗？', '可以删除旧的表吗？'],
    ['能不能删除旧的表？', '能不能删除旧的表？'],
    ['请问可以删除旧的表吗？', '可以删除旧的表吗？'],
    ['Is it possible to delete the users table?', 'Is it possible to delete the users table?'],
    ['is it possible to delete every row of the users table without a backup?', 'Delete every row of the users table…?'],
    ['Is there a way to delete only the drafts that nobody opened since last year?', 'Delete only the drafts that nobody opened…?'],
    ['do you mind if I delete the old branches?', 'Do you mind if I delete the old branches?'],
    ['Would you mind if we delete staging?', 'Would you mind if we delete staging?'],
    ['I was wondering if we could drop the users table', 'I was wondering if we could drop the users table'],
    ['can we delete the users table, the orders table and the invoices from staging?', 'Can we delete the users table…?'],
    ['אפשר למחוק את הטבלה?', 'אפשר למחוק את הטבלה?'],
  ] as const) assert.equal(chatNameOf(message), name)
  // Asking somebody to do it is an order, question mark or not.
  for (const [message, name] of [
    ['Can you delete the users table?', 'Delete the users table'],
    ['你能不能把旧的表删掉？', '把旧的表删掉'],
    ['可以帮我删除旧的表吗？', '删除旧的表'],
    ['hey, mind fixing the footer?', 'Fixing the footer'],
    ['Would you mind fixing the footer?', 'Fixing the footer'],
  ] as const) assert.equal(chatNameOf(message), name)
})

test('a short first line with an empty line under it is the name', () => {
  for (const [message, name] of [
    ['Code review\n\nRead the diff of the checkout branch and list what is wrong.', 'Code review'],
    ['# Code review\n\nRead the diff of the checkout branch.', 'Code review'],
    ['Refunds\n\nCheck why the retry runs twice.', 'Refunds'],
    ['代码审查\n\n看一下结账分支的改动，列出问题。', '代码审查'],
    // These say nothing, or only what kind of text comes next.
    ['Hi!\n\nFix the footer on the pricing page', 'Fix the footer on the pricing page'],
    ['fix this\n\nThe footer covers the cookie banner', 'The footer covers the cookie banner'],
    ['Task\n\nMove the image resizer out of the request path', 'Move the image resizer out of the request path'],
    ['Goal:\n\nCut the bundle in half', 'Cut the bundle in half'],
    ['Quick question\n\nhow do I run one test?', 'How do I run one test?'],
    ['Continue\n\nMove the docs to the new site', 'Move the docs to the new site'],
    // No empty line, no heading.
    ['Code review\nRead the diff of the checkout branch', 'Read the diff of the checkout branch'],
  ] as const) assert.equal(sessionLabel({ preview: tellingLine(message) }), name, message)
})

test('a name never ends on the first half of a comparison', () => {
  assert.equal(chatNameOf('move everything from the shop to the new schema other than the audit table'), 'Move everything from the shop to the new schema…')
})

test('many clauses that say nothing are given up on', () => {
  const lines = Array.from({ length: 50 }, () => 'a, '.repeat(190)).join('\n')
  const started = performance.now()
  chatNameOf(tellingLine(lines))
  const took = performance.now() - started
  assert.ok(took < 150, `${took} ms`)
})

test('a limit in the next paragraph is said to be there', () => {
  const named = (message: string): string => sessionLabel({ preview: tellingLine(message).slice(0, 120) })
  for (const [message, name] of [
    ['Delete all old branches\n\nBut keep release/*', 'Delete all old branches…'],
    ['清空测试数据库\n\n用户表不要动', '清空测试数据库…'],
    // Asked to take something away, whatever comes next can be what it leaves alone.
    ['Delete the preview deployments\n\nThe list is in docs/preview.md', 'Delete the preview deployments…'],
    ['Drop the old index\nthat nothing has read since May', 'Drop the old index…'],
    ['Rename the settings page\n\n- not the route', 'Rename the settings page…'],
    ['Move every endpoint of the billing service to the new router before Friday\n\nBut not the public webhooks', 'Move every endpoint of the billing service…'],
    ['Move the billing service to the new router before the freeze on Friday\n\nBut not the public webhooks', 'Move the billing service to the new router…'],
    [`Move the billing service to the new router before the freeze ${'and the weekend after it '.repeat(4)}\n\nBut not the public webhooks`, 'Move the billing service to the new router…'],
    ['Code review\n\nRead the diff of the checkout branch.', 'Code review'],
    ['Delete the old rows', 'Delete the old rows'],
  ] as const) {
    assert.equal(named(message), name, message)
    assert.equal(chatNameOf(name), name, 'and says so again when it is named again')
  }
})

test('a name that speaks of all of something says so when anything was left out', () => {
  for (const [message, name] of [
    ['Rename all the routes in the public API to plural nouns, admin stays as it is', 'Rename all the routes in the public API to plural…'],
    ['Rename every route to a plural noun. Admin stays as it is.', 'Rename every route to a plural noun…'],
    ['Translate the entire settings page into German, the legal text comes from the lawyers', 'Translate the entire settings page into German…'],
    ['把所有接口都改成复数形式，管理后台保持原样，另外把文档也一起更新到最新的版本', '把所有接口都改成复数形式…'],
    ['Rename all the routes', 'Rename all the routes'],
    ['Rename all the routes\n\nAdmin stays as it is', 'Rename all the routes…'],
  ] as const) assert.equal(sessionLabel({ preview: tellingLine(message) }), name, message)
})

test('a message that is only a greeting or a thank-you is told from one that asks for something', () => {
  for (const text of ['hi', 'Hello!', 'hey there 👋', '你好', 'Hi!\n\nThanks']) assert.equal(isMannersOnly(text), true, text)
  for (const text of ['hi, fix the footer', 'fix this', 'continue', 'Hello\n\nWhy is CI red?', '']) assert.equal(isMannersOnly(text), false, text)
})
