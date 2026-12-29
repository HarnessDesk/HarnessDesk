/**
 * What a chat is called when nobody gave it a name: a few of the person's own words.
 *
 * Most agents never name a chat, so every list fell back to the first message and read as a column of whole
 * sentences. `chatNameOf` makes a short name out of that message: the greeting and the manners go, a path or a link
 * is said by its last part, and a long sentence ends where one of its clauses does. It only ever leaves words out, so
 * a name is always something the person said, and no model is asked.
 *
 * `tellingLine` picks the line of a message the name is made from, which is also the line kept whole for hover and
 * for search. It is the first that says something: past a "hi", and around a pasted log or a block of code.
 */

/** How wide a name may be, in Latin letters. A Chinese, Japanese or Korean character takes the room of two. */
export const CHAT_NAME_WIDTH = 48
/** How much wider it may be where that lets it end as its person ended it. */
const SLACK = 4
/** No name needs more of a line than this, and no pattern below is run on more. */
const READ = 600
/** The lines looked at in a pasted message: its beginning, and its end, where the question about it often stands. */
const HEAD_LINES = 300, TAIL_LINES = 100

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u4dbf\u4e00-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u
/** How wide a name is drawn, in the room of a Latin letter: a Chinese, Japanese or Korean character takes two. */
export const nameWidthOf = (text: string): number => {
  let width = 0
  for (const char of text) width += WIDE.test(char) ? 2 : 1
  return width
}

/** Characters that draw nothing, or turn the text around them. Joiners stay: emoji and several scripts need them. */
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g
const LIST_MARK = /^(?:#{1,6}\s+|>\s*|[-*+•]\s+(?:\[[ xX]?\]\s+)?|\d{1,3}(?:[.)]\s+|、\s*)|\(\d{1,3}\)\s*)+/

/** The words of a line, without the marks that format them. */
const plain = (line: string): string => line.slice(0, READ).replace(UNSEEN, '').replace(/\s+/g, ' ').trim()
  .replace(LIST_MARK, '')
  .replace(/!?\[([^\][]{1,200})\]\([^()\s]{1,400}\)/g, '$1')
  .replace(/\*\*(?=\S)([^*]{1,200})\*\*/g, '$1')
  .replace(/`+/g, '').trim()

// ------------------------------------------------------------- links and paths

const URL_LIKE = /\bhttps?:\/\/[\w\-.~:/?#@!$&'*+,;=%]+/gi
/** Part of a link that only a machine reads. */
const ID_LIKE = /^(?:[0-9a-f-]{12,}|\d{5,}|(?=\w*\d)(?=\w*[A-Za-z])[\w-]{18,}|index\.\w+)$/i

const linkName = (url: string, alone: boolean): string => {
  const [host = '', ...rest] = url.replace(/^https?:\/\//i, '').split(/[?#]/)[0]!.split('/').filter(Boolean)
  const path = rest.join('/')
  const issue = /([^/]+)\/(?:-\/)?(?:issues|pull|pulls|merge_requests|discussions)\/(\d+)/.exec(path)
  if (issue) return `${alone ? issue[1] : ''}#${issue[2]}`
  const commit = /\/commit\/([0-9a-f]{7})[0-9a-f]*$/i.exec(path)
  if (commit) return commit[1]!
  const last = rest.findLast((part) => !ID_LIKE.test(part) && !/^(?:watch|view|edit|share|embed|search|new)$/i.test(part))
  try { return last ? decodeURIComponent(last) : host.replace(/^www\./, '') } catch { return last! }
}

const PATH_LIKE = /@?(?:[A-Za-z]:[\\/]|~\/|\.{1,2}\/|\/)?(?:[\w.$+@[\]-]{1,80}[\\/]){1,30}[\w.$+@[\]-]{0,120}(?::\d+){0,2}/g
const EXTENSION = /\.[A-Za-z]\w{0,9}$/
const FOLDERS = new Set(['app', 'apps', 'assets', 'bin', 'client', 'cmd', 'components', 'config', 'docs', 'e2e', 'internal', 'lib', 'libs', 'node_modules', 'packages', 'pages', 'pkg', 'public', 'scripts', 'server', 'services', 'src', 'test', 'tests', 'tools', 'utils'])
const SYSTEM_ROOTS = new Set(['users', 'home', 'var', 'etc', 'usr', 'opt', 'tmp', 'private', 'volumes', 'mnt', 'srv', 'root', 'library', 'applications', 'workspace', 'workspaces'])
/** A last part many folders have, so the one before it is said too. */
const COMMON = /^(?:index|main|mod|lib|page|layout|route|style|styles|types|utils|readme|package|config|__init__)\.\w+$/i

/** A path by its last part. A web route (`/api/orders`), a branch and `and/or` are not paths on a disk, and stay. */
const pathName = (raw: string): string => {
  const path = raw.replace(/^@(?=[^/\\]*[/\\].*\.\w+$|[~./])/, '').replace(/(?::\d+)+$/, '')
  const dots = /[.]+$/.exec(path)?.[0] ?? ''
  // A home folder is `~`: its own name is a person's account.
  const at = path.slice(0, path.length - dots.length).replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+(?=[\\/]|$)/i, '~')
  if (/^~[\\/]?$/.test(at)) return `~${dots}`
  const parts = at.split(/[\\/]+/).filter((part) => part !== '' && !/^(?:\.{1,2}|~|[A-Za-z]:)$/.test(part))
  const last = parts.at(-1)
  if (!last) return raw
  const rooted = /^(?:~|\.{1,2}[\\/]|[A-Za-z]:)/.test(at) || (/^\//.test(at) && SYSTEM_ROOTS.has(parts[0]!.toLowerCase()))
  const file = EXTENSION.test(last)
  if (rooted && !file && parts.length === 1 && path.startsWith(at)) return raw
  if (!rooted && !(file && parts.length > 1) && !(parts.length > 2 && !/^[/@]/.test(path) && parts.some((part) => FOLDERS.has(part)))) return raw
  const before = parts.at(-2)
  return `${before && (COMMON.test(last) || FOLDERS.has(last)) ? `${before}/` : ''}${last}${dots}`
}

const shortRefs = (text: string): string => {
  const alone = !/\s/.test(text) || /^https?:\/\/\S+\s+\S+(?:\s+\S+){0,3}$/i.test(text)
  return text.split(URL_LIKE).reduce((said, between, at) => {
    const link = at === 0 ? '' : urls(text)[at - 1]!
    return said + link + between.replace(PATH_LIKE, pathName)
  }, '')
  function urls(whole: string): readonly string[] {
    return (whole.match(URL_LIKE) ?? []).map((url) => {
      const end = /[.,;:!?']+$/.exec(url)?.[0] ?? ''
      return linkName(url.slice(0, url.length - end.length), alone) + end
    })
  }
}

/** What tells one chat from another even after the sentence it stood in was cut: an issue, a ticket, a file. */
const REF = /(?<![\w&/])#\d{1,7}\b|\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b|(?<![\w/])[\w-]{1,40}(?:\/[\w-]{1,40}(?:\.[\w-]{1,20})*)?\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|cs?|cc|cpp|h|hpp|php|vue|svelte|css|scss|html?|json|ya?ml|toml|md|sql|sh|ps1|txt|csv|xml|proto|lua|ex|dart)\b/
const refsOf = (text: string): readonly string[] => {
  const found = [...text.matchAll(new RegExp(REF.source, 'g'))].map((match) => match[0])
  return [...found.filter((ref) => !ref.includes('.')), ...found.filter((ref) => ref.includes('.'))]
}

// ------------------------------------------------- what is said around the ask

/** Ends a phrase at the front: the next word begins, or the message ends. */
const AFTER = String.raw`(?=[\s,،，、.!！。:;؛~—–-]|$)`
const lead = (phrases: readonly string[], after = AFTER): RegExp => new RegExp(`^(?:${phrases.join('|')})${after}`, 'iu')
const GAP = /^[\s,،，、.!！。:;؛~—–-]+/u

/** Asking somebody for something. What follows is the ask, so a question mark at its end was only manners. */
const ASKING: readonly RegExp[] = [
  lead([
    'please', 'pls', 'plz', 'kindly',
    '(?:can|could|would|will) (?:you|u|ya)(?! mind)(?: (?:please|pls|maybe|possibly|just|also|now|help me(?: to)?|help us(?: to)?))*',
    '(?:(?:would|do) )?(?:you )?mind(?= \\p{L}+ing\\b)', "(?:i|we)(?:'d| would) (?:like|love) (?:you )?to(?! (?:know|ask)\\b)", '(?:i|we) (?:just |also |really )?(?:want|need) (?:you )?to(?! (?:know|ask)\\b)',
    '(?:what )?(?:i|we) (?:really )?(?:want|need) is(?: for you to)?', '(?:i|we) need (?:some )?help(?: with| to)?', '(?:i|we) (?:just |also )?need(?= (?:a|an|some)\\b)',
    "(?:i'?m|i am|we'?re|we are) (?:trying|looking|hoping|going) to", "let'?s", 'let us', 'help me(?: to| with)?', 'help with',
    'you (?:should|need to|must)', '(?:your|the) (?:task|job|goal) is to', 'go ahead and', 'try to',
    '(?:i was wondering|i wonder) if you (?:could|can)',
    'any chance you (?:could|can)', '(?:tell|show) me(?= (?:why|how|what|where|which)\\b)',
    // Spanish, French, German, Portuguese, Italian, Dutch, Polish, Turkish, Indonesian, Vietnamese
    'por favor', '(?:me )?(?:puedes|podr[ií]as|pod[eé]s)', '(?:quiero|necesito|quisiera|me gustar[ií]a) que', 'ay[uú]dame a', '(?:necesito|quiero)',
    "s'?il (?:te|vous) pla[iî]t", 'stp', 'svp', '(?:est-ce que )?(?:peux-tu|pourrais-tu|pouvez-vous|pourriez-vous|tu peux|tu pourrais)', "j'?aimerais(?: que tu)?", 'je (?:veux|voudrais)(?: que tu)?', 'aide-moi à',
    'bitte', '(?:kannst|k[oö]nntest|w[uü]rdest) du(?: (?:bitte|mir|mal))*', 'k[oö]nnen sie(?: bitte)?', 'ich (?:m[oö]chte|will)(?:, dass du)?', 'ich brauche', 'hilf mir(?: bei)?',
    '(?:voc[eê] )?(?:pode|poderia|consegue)', '(?:preciso|quero|gostaria) que(?: voc[eê])?', 'me ajud[ae] a',
    'per favore', 'puoi', 'potresti', 'vorrei che', 'ho bisogno di', 'aiutami a', 'alsjeblieft', '(?:kun|zou) je', 'prosz[eę]', '(?:czy )?mo[zż]esz', 'l[uü]tfen',
    'tolong', 'bisakah (?:kamu|anda)', 'bạn có thể', 'làm ơn', 'hãy', 'giúp (?:tôi|mình)',
    // Russian, Ukrainian, Arabic, Hebrew, Hindi
    'пожалуйста', '(?:не )?мог(?:ли)? бы (?:ты|вы)', '(?:можешь|можете)(?: ли)?', '(?:мне )?(?:нужно|надо)', 'помоги(?:те)?(?: мне)?', 'хочу, чтобы ты', 'будь ласка', 'можеш',
    'من فضلك', 'لو سمحت', 'هل (?:يمكنك|تستطيع)', 'أريد منك أن', 'أريد أن', 'בבקשה', 'אתה יכול', 'תוכל', 'कृपया', 'क्या (?:आप|तुम)',
  ]),
  // Chinese, Japanese and Thai write no space after them. 请求, 要求 and 可以了 are other words.
  lead(['请(?!求|假|教)(?:你|您)?', '請(?!求|假|教)(?:你|您)?', '麻烦(?:你|您)?', '麻煩(?:你|您)?', '[帮幫](?:我|我们|我們|忙)(?:一下)?',
    // Whether it may be done at all is a question; asked of somebody, or for me, it is an order.
    '(?:你|您)(?:能不能|能否|可不可以|是否可以|可以(?!了)|可否)', '(?:能不能|能否|可不可以|(?:是否|是不是)?可以|可否)(?=[帮幫请請]|麻[烦煩]|[给給]我(?!们|們))', '我(?:想|需要|希望|要(?!求))(?:要|让|讓|请|請)?(?:你|您)?', '希望(?:你|您)?', '你(?=[帮幫看把先给給])',
    '(?:看看|看一下|看下|查一下|告诉我|說一下|说一下|知道)(?=为什么|為什麼|怎么|怎麼|如何|是不是|哪)', 'ช่วย', 'กรุณา'], ''),
]

/**
 * Asking whether something may or can be done. It keeps its opening while it fits; a longer one gives the opening up and
 * keeps its question mark, since without either it reads as an order.
 */
const WHETHER = [
  lead(['is there (?:a|any) way (?:to|(?:we|i) can)', '(?:is it|would it be) (?:possible|ok|okay|fine|safe) to', '(?:i was wondering|i wonder) if(?: (?:we|i) (?:could|can|should))?', 'any chance (?:we|i) (?:could|can)', 'ممكن', 'אפשר']),
  lead(['(?:能不能|能否|可不可以|可否|(?:是否|是不是)?可以(?!了)|是否能)'], ''),
]

/** Greetings, thanks and joining words: said before the ask, no part of it. */
const FILLER: readonly RegExp[] = [
  lead(['(?:hi|hey|hello|yo|hiya)(?: (?:there|all|team|everyone|folks|guys|again)| [\\p{L}]+(?=,| (?:can|could|please|i|would)\\b))?', 'good (?:morning|afternoon|evening)',
    'ok(?:ay)?', 'so', 'now', 'also', 'and', 'then', 'but', 'btw', 'fyi', 'actually', 'basically', 'just', 'maybe', 'perhaps', 'the (?:thing|problem|issue|bug) is(?: that)?', 'it (?:would|will) be (?:great|nice|good|cool|awesome|helpful|useful) (?:if|to)', "(?:i|we)(?:'ve| have) been (?:seeing|getting|having)", 'h?um+', 'hm+', '(?:well|right|alright|great|cool|nice|perfect|sure|yes|yeah|no|next|first|first of all|anyway|asap|urgent|halo)(?=[,.!:])',
    '(?:(?:a|one) )?(?:quick|more|another|small|simple) (?:question|thing|one)', '(?:thanks|thank you|thx|ty)(?: (?:a lot|so much|again))?(?=[,.!])',
    "(?:i'?m )?not sure (?:if|whether) (?:this|it)(?:'s| is) (?:a bug|expected|intended|on purpose)(?: or not)?(?=[,:;.]| but)", 'it (?:seems|looks|appears)(?: (?:like|that))?', '(?:i|we) (?:just )?(?:noticed|see|saw|found|reali[sz]ed|think|believe|feel|guess) (?:that|like)', '(?:i|we) (?:think|guess)(?= we)', 'we should',
    '(?:i|we) have (?:a|an) (?:quick |small )?(?:question|problem|issue)(?: (?:about|with|on|where))?', "(?:i'?m|i am|we'?re|we are)(?= (?!trying|looking|hoping|going)\\p{L}+ing\\b)",
    'hola', 'buenas(?: tardes| noches)?', 'buenos d[ií]as', 'bonjour', 'bonsoir', 'salut', 'coucou', 'hallo', 'moin', 'guten (?:morgen|tag|abend)', 'ol[aá]', 'oi', 'bom dia', 'boa tarde', 'ciao', 'buongiorno', 'hoi', 'cze[sś][cć]', 'merhaba', 'xin chào', 'chào(?: bạn)?',
    'привет', 'здравствуй(?:те)?', 'добрый день', 'привіт', 'مرحبا', 'مرحبًا', 'أهلا', 'السلام عليكم', 'שלום', 'היי', 'नमस्ते', '안녕하세요', '안녕', '저기요', '혹시', '그럼']),
  // A label on the message, not a word of it.
  /^(?:task|todo|goal|request|question|title|subject|prompt|problem|issue|任务|需求|问题)\s*[:：]/iu,
  lead(['你好(?:啊|呀)?', '您好', '嗨', '哈喽', '大家好', '早上好', '晚上好', '(?:然后|然後|接下来|接下來|现在|現在|对了)(?!的)', '另外(?!一|的)', '(?:还有|還有)(?!没|沒|多少|几|幾|的|个|個)', '顺便', '順便', '其实', '其實', '(?:我)?(?:想|要)?(?:请|請)[问問](?:一下|下)?', '我?(?:想|要)(?:问|問|知道)(?:一下|下)?(?!为什么|為什麼|怎|如何|哪|什|题|題)',
    '我(?:发现|發現|觉得|覺得|感觉|感覺|注意到)', '(?:好的?|那个?|那個|嗯)(?=[，,。 ])',
    'こんにちは', 'こんばんは', 'おはようございます', 'お疲れ(?:様|さま)です', 'すみません(?:が)?', 'すいません', 'あの(?=、)', 'では(?=、)', 'じゃあ(?=、)', 'สวัสดี(?:ครับ|ค่ะ|คะ)?'], ''),
]

const LAST_WORDS = /[\s,،，、]+(?:please|pls|plz|(?:thanks|thank you)(?: (?:a lot|so much|in advance|again))?|thx|ty|cheers|asap|lol|if (?:possible|you can)|por favor|gracias|s'?il (?:te|vous) pla[iî]t|stp|svp|merci|bitte|danke|obrigad[oa]|per favore|grazie|пожалуйста|спасибо|дякую|alsjeblieft|lütfen|teşekkürler|proszę|dzięki|من فضلك|شكرا|בבקשה|תודה|cảm ơn|(?:giúp (?:mình|tôi)(?: nhé)?|nhé))$/iu
const LAST_WORDS_JOINED = /[\s,，、]*(?:谢谢(?:你|您)?|謝謝(?:你|您)?|多谢|感谢|辛苦了|(?<=[\p{sc=Han}\p{sc=Katakana}ー]{2})して(?:ください|下さい|(?:いただけ|もらえ|くれ)(?:ますか|ませんか)|ほしい(?:です)?|欲しい(?:です)?)|(?:ください|下さい|(?:いただけ|もらえ|くれ)(?:ますか|ませんか)|ほしいです|欲しいです)|を?教えて(?:ください|下さい|ほしいです|欲しいです)?|を?お願い(?:します|致します|いたします)|\s?알려\s?(?:주세요|줘)|(?:\s?해)?\s?(?:주세요|주실 수 있나요|주실래요)|\s?부탁(?:드립니다|드려요|해요|해)|นะครับ|นะคะ|ครับ|ค่ะ|หน่อย)$/u
const LAST_IF_ASKED = /(?:\s+for me|可以吗|可以嗎|好吗|好嗎|行吗|行嗎|行不行|吗|嗎|吧)$/iu
/** Said in the middle of an ask, between its words. */
const MANNERS_WITHIN = /[,\s]+(?:please|пожалуйста|por favor|s'il te plaît|bitte)[,\s]+(?=\S)/giu
/** "Look at cart.ts and …": what is to be done comes after it, and the file is said beside it when it is cut. */
const LOOK_FIRST = /^(?:(?:take|have) a )?(?:look (?:at|into|in)|check(?: out)?|read|open|see) (\S+)(?:,? and(?: then)?|,? then|,)\s+/iu
const ENDING = /[\s,،，、;؛；:：.。!！…—–-]+$/u

interface Ask {
  readonly text: string
  readonly refs: readonly string[]
  /** The sentences that came after it in the same line. */
  readonly after?: string
}

/** A sentence without what is said around its ask. Never empty for a sentence that holds a word. */
const askOf = (sentence: string): Ask => {
  let text = sentence.replace(MANNERS_WITHIN, ' ').trim(), asked = false, whether = false
  const refs = refsOf(text)
  for (let turn = 0; turn < 12; turn++) {
    const before = text
    for (const [patterns, asks] of [[FILLER, false], [ASKING, true]] as const) {
      for (const pattern of patterns) {
        const found = pattern.exec(text)
        const rest = found ? text.slice(found[0].length).replace(GAP, '') : ''
        if (/[\p{L}\p{N}]/u.test(rest)) { text = rest; asked ||= asks }
      }
    }
    if (asked) text = text.replace(/^a way to\s+/i, '')
    const may = nameWidthOf(text) > CHAT_NAME_WIDTH + SLACK ? WHETHER.map((pattern) => pattern.exec(text)).find(Boolean) : null
    if (may && /[\p{L}\p{N}]/u.test(text.slice(may[0].length))) { text = text.slice(may[0].length).replace(GAP, ''); whether = true }
    const look = LOOK_FIRST.exec(text)
    if (look && refsOf(look[1]!).length > 0) text = text.slice(look[0].length)
    if (text === before) break
  }
  let question = whether || /[?？؟]\s*$/u.test(text) && !asked
  text = text.replace(/[\s?？؟!！]+$/u, '')
  for (let turn = 0; turn < 4; turn++) {
    const before = text
    for (const pattern of [ENDING, LAST_WORDS, LAST_WORDS_JOINED, ...(asked && !whether ? [LAST_IF_ASKED] : [])]) {
      const rest = text.replace(pattern, '')
      if (rest === text || !/[\p{L}\p{N}]/u.test(rest)) continue
      text = rest
      if (pattern !== ENDING) question = whether
    }
    if (text === before) break
  }
  return { text: question && text ? `${text}${/[？؟]/u.exec(sentence.slice(-3))?.[0] ?? (WIDE.test(text) ? '？' : '?')}` : text, refs }
}

// ------------------------------------------------------ which sentence says it

/** What the work is in or with, said before the ask: it names every chat of a project alike. */
const BACKGROUND = /^(?:(?:i|we)(?:'ve| have)(?: got)? (?:a|an|this|the|two|three|some|our|my)\b(?!.*\b(?:bug|error|crash|leak|race)\b)|(?:i'?m|i am|we'?re|we are) (?:using|on|running|working (?:on|with|in)|building|developing|new to|a|an)\b|(?:this|that) is (?:a|an|the|my|our)\b|(?:here is|here'?s|here are|attached|see (?:the )?(?:attached|below))\b|you(?:'re| are) (?:a|an|the)\b|act as\b|(?:in|for|given) (?:this|the|our|my) (?:repo|repository|project|codebase|folder|app|workspace)(?:$|,)|(?:context|background|setup|stack|env|environment|背景)\s*[:：]|my name is\b|(?:i|we) (?:maintain|manage|own|work (?:on|at|in|with))\b|(?:请|請)?(?:你|您)?(?:是一|作为|作為|假设你|假設你)|我有一个|我们有|这是)/iu
const POINTING = new Set(('a about above again an and any anything as at attached bad below broken bug can check code console context background overview description instructions task details could debug do does doesn\'t doesnt don\'t error errors explain failing fails file files fix fixed follow following for from get gets getting got happen happened happening happens has have hello help here hey hi how i i\'m idea implement in is isn\'t issue it it\'s its keep keeps log logs look me message mine my not now of on one ok okay output plan please problem question review run same see seeing slow so solve spec steps still tasks tell thanks that the them then there these they thing this those to trace try urgent wrong weird what what\'s when why with work working works you your').split(' '))
const POINTING_JOINED = /^(?:这个|这|那个|该|报错|错误|错|怎么回事|怎么|什么|为什么|为啥|原因|解决|修复|修|改|一下|问题|代码|日志|如下|以下|下面|是|了|的|吗|呢|吧|出现|遇到|有|个|看看|看|帮|我|你|bug|error|\s)+$/iu

/** A greeting or a thank-you with nothing after it. */
const mannersOnly = (text: string): boolean => [...FILLER, ...ASKING].some((pattern) => {
  const found = pattern.exec(text)
  return found !== null && !/[\p{L}\p{N}]/u.test(text.slice(found[0].length))
}) || LAST_WORDS.test(` ${text}`) && LAST_WORDS.exec(` ${text}`)!.index === 0

/** A sentence that only points at something: "fix this", "what does it do", 这个报错怎么回事. */
const pointsOnly = (text: string): boolean => {
  const bare = text.replace(/[?？!！.,，。:：]+/gu, ' ').trim()
  return mannersOnly(bare) || refsOf(bare).length === 0 && (POINTING_JOINED.test(bare) || bare.toLowerCase().split(/\s+/).every((word) => POINTING.has(word)))
}

const saysEnough = (text: string): boolean =>
  /\S\s+\S/.test(text) || refsOf(text).length > 0 || (/[\p{L}]/u.test(text) && nameWidthOf(text) >= 6 && /[^\u0000-\u024f]/u.test(text))

const sentencesOf = (line: string): readonly string[] =>
  line.split(/(?<=[.!?…؟](?<!\b(?:e\.g|i\.e|vs|etc|approx|cf|no|dr|mrs?|ms|st|z\.B|bzw)\.))\s+|(?<=[。！？])\s*|\s+\d{1,2}[.)]\s+/iu).filter((part) => part && part.trim() !== '')

/** "I'm Jane": who is asking, not what. */
const WHO = /^I(?:'|’)?(?:m| am) \p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)?$/u

const isBackground = (sentence: string): boolean =>
  [sentence.replace(GAP, '').trim(), askOf(sentence).text].some((text) => BACKGROUND.test(text) || WHO.test(text.replace(ENDING, '')))

type Weight = 'says' | 'background' | 'points'
/** How many clauses are looked at before a message that says nothing is given up on. */
const CLAUSES = 20
const chosen = (line: string, budget = { clauses: CLAUSES }): Ask & { readonly weight: Weight } => {
  const sentences = sentencesOf(line).slice(0, CLAUSES)
  const after = (at: number): string => sentences.slice(at + 1).join(' ')
  const asks = sentences.map((sentence, at) => ({ ...askOf(sentence), background: isBackground(sentence), after: after(at) }))
  const says = asks.find((ask) => !ask.background && !pointsOnly(ask.text) && saysEnough(ask.text))
  if (says) return { ...says, weight: 'says' }
  // "I'm using Postgres 16, and the migration hangs": the ask stands in the same sentence, a clause later.
  for (const [on, sentence] of sentences.entries()) {
    const clauses = sentence.split(/,\s+|[，；]\s*|\s+(?=(?:and|but|so)\s+(?:the|it|when|whenever|i|we|now|every|its|this|that|my|our)\b)/iu)
    for (let at = 1; at < clauses.length && budget.clauses > 0; at++) {
      budget.clauses--
      const ask = askOf(clauses.slice(at).join(', '))
      const opening = askOf(clauses[at]!).text
      if (!BACKGROUND.test(opening) && !pointsOnly(opening) && (/\S\s+\S+\s+\S/.test(opening) || (saysEnough(opening) && WIDE.test(opening)))) return { ...ask, after: after(on), weight: 'says' }
    }
  }
  const background = asks.find((ask) => ask.background && saysEnough(ask.text))
  if (background) return { ...background, weight: 'background' }
  return { ...(asks.find((ask) => saysEnough(ask.text)) ?? asks[0] ?? { text: '', refs: [] }), weight: 'points' }
}

// ----------------------------------------------------------- cut to a name

const CLAUSE = /[,،，;؛；：](?=\s|[^\u0000-\u024f])|:\s|[、（]|\s[—–-]\s|\s\(|\s(?=(?:and|but|or|so|because|since|that|which|who|when|while|where|whenever|after|before|if|unless|until|then|instead|without|y|pero|porque|cuando|et|mais|parce|quand|und|aber|weil|wenn|dass|e|mas|quando|perché|и|но|потому|когда|чтобы)\s)|(?=但是|但|因为|因為|所以|然后|然後|并且|並且|而且|如果)/giu
/** Words a name does not end on: they lead to what was cut away. */
const LEADS_ON = new Set('a an the to of in on at for with from by and or but so that which who when where while if as into onto than then without except excluding unless until is are was were be been being it its my our your their this these those not because about can could will would should has have had do does did doesn\'t doesnt don\'t dont i we you they there also only just more very de la el los las un una y o que en para con por del al le les des du et ou à au aux pour dans sur avec qui und oder der das den dem ein eine zu im am mit für auf von dass e o os as um uma do da dos das no na nos nas em com il lo gli di che per и в на с к по от для что из за или не ال في من على إلى أن و של את עם על'.split(' '))
const JOINED_LEADS_ON = /[的了和在把是与與及或到从從对對给給让讓被并並就也都还還要会會のをにはがでとへもや、]+$/u

const segmenters = new Map<'word' | 'grapheme', Intl.Segmenter | null>()
const segments = (text: string, granularity: 'word' | 'grapheme'): readonly string[] => {
  if (!segmenters.has(granularity)) segmenters.set(granularity, typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity }) : null)
  const segmenter = segmenters.get(granularity)
  return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : [...text]
}
/** As many whole pieces as fit. */
const fit = (pieces: readonly string[], width: number): string => {
  let said = '', room = width
  for (const piece of pieces) {
    room -= nameWidthOf(piece)
    if (room < 0) break
    said += piece
  }
  return said
}

/** An opening bracket or quote with no end is left out, with what stood in it. */
const closed = (text: string): string => {
  for (const [open, close] of [['(', ')'], ['（', '）'], ['[', ']'], ['“', '”'], ['「', '」'], ['"', '"']] as const) {
    const at = text.lastIndexOf(open)
    if (at > 0 && (open === close ? text.split(open).length % 2 === 0 : !text.includes(close, at))) text = text.slice(0, at)
  }
  return text
}

/** The first half of "other than", "instead of": it says nothing without the second. */
const HALF = /\s(?:other|rather|more|less|\p{L}+er|instead|such|apart|aside|due|along|because|next|similar)$/iu
const OF = /^(?:than|of|as|from|to|with)(?!\p{L})/iu

/** Without the words at its end that lead to what was cut away. `next` is what came right after them. */
const ended = (text: string, next = ''): string => {
  const words = closed(text).replace(ENDING, '').split(' ')
  let half = OF.test(next.trimStart())
  while (words.length > 2 && (LEADS_ON.has(words.at(-1)!.toLowerCase()) || HALF.test(` ${words.at(-1)}`) && half)) half = OF.test(words.pop()!)
  const kept = words.join(' ').replace(ENDING, '')
  const joined = kept.replace(JOINED_LEADS_ON, '')
  return joined.length > 3 ? joined : kept
}

/**
 * What takes something back from the words before it. A name that ends before one of these says more than its person
 * did ("delete the old rows" / "except this year's"), so it does not end there without saying that there is more.
 */
const LIMIT = /(?<![\p{L}\p{M}])(?:except(?:ing)?|excluding|exclude|unless|without|(?:apart|aside) from|other than|but|not|nothing else|as long as|provided that|until|(?<!\b(?:we|i|it|they|you|that|which|who|he|she) )only|außer|ausgenommen|ohne|nicht|nur|kein\p{L}*|aber|sauf|excepté|hormis|sans|pas|seulement|uniquement|mais|à moins|excepto|salvo|menos|sin|sólo|solo|solamente|únicamente|pero|exceto|sem|não|somente|apenas|mas|tranne|eccetto|senza|non|soltanto|behalve|niet|zonder|alleen|maar|tenzij|кроме|за исключением|не|без|только|но|если|лишь|крім|лише|тільки|але|oprócz|nie|bez|tylko|ale|chyba że|hariç|dışında|ama|sadece|kecuali|tanpa|hanya|jangan|trừ|không|nhưng|ما عدا|إلا|باستثناء|بدون|فقط|لكن|חוץ|מלבד|בלי|רק|אבל|לא)(?![\p{L}\p{M}])|除了|除非|除外|以外|之外|但|不过|不過|不要|不用|别(?!的|人|名)|別(?!的|人|名)|勿|不能|不可|禁止|只(?!是因)|仅|僅|如果|保留|跳过|跳過|除く|除いて|ただし|だけ|のみ|しない|ないで|なしで|場合|제외|빼고|말고|하지 ?마|없이|않/iu
/** The same, where only its place at the start of a clause makes it one: "keep the drafts", "if they are merged". */
const LIMIT_FIRST = /(?:^\s*|[,;:.!?—–-]\s*|(?<!\p{L})(?:and|but|so|then|please|just|y|et|und|e)\s+)(?:don['’]?t|do not|never|no|leave|keep|skip|ignore|if|when they|si|se|ne|wenn|falls)(?![\p{L}'’])|\sif\s/iu
/** Asked to take something away, a clause that was cut is said to be missing whatever it was: every word there counts. */
const REMOVES = /^(?:(?:can|could|should|may) (?:we|i) |how (?:do|can) i )?(?:delete|remove|drop|erase|wipe|clear|clean|purge|destroy|kill|stop|disable|revoke|reset|revert|roll ?back|undo|truncate|uninstall|overwrite|discard|prune|cancel|get rid of|force[- ]push|rm|supprime|efface|enlève|retire|lösche?|entferne?|elimina|borra|quita|apaga|remov[ea]|cancella|verwijder|usuń|удали|сотри|очисти|видали|sil|hapus|xóa|احذف|امسح|מחק|הסר)(?!\p{L})|删|刪|清空|清除|清理|移除|去掉|关掉|關掉|停用|禁用|回滚|回滾|重置|覆盖|覆蓋|削除|消して|삭제|지워/iu
/** A name that speaks of all of something claims more than any other, so it too says when anything was left out. */
const WHOLE = /(?<!\p{L})(?:all|every(?:thing|one|body|where)?|each|entire|whole|any(?:thing|one|body|where)?)(?!\p{L})|全部|所有|每个|每個|一切/iu
/** Whether whatever was left out after these words counts, not only what is known to take something back. */
const claims = (name: string): boolean => REMOVES.test(name) || WHOLE.test(name)
const limits = (rest: string): boolean => /[\p{L}\p{N}]/u.test(rest) && (LIMIT.test(rest) || LIMIT_FIRST.test(rest))
/** A sentence, or a line, that begins with a limit is about the one before it. */
const LIMITS_BEFORE = (text: string): boolean => limits(text.trim().split(/\s+/).slice(0, 3).join(' ').slice(0, 24)) && !/^\s*(?:if|when|如果|if's)(?!\p{L})/iu.test(text)

/** `open`: the text was cut before it got here, so where it ends is no end either. */
const cut = (text: string, width: number, open = false, slack = 0): string => {
  if (nameWidthOf(text) <= width + slack && !open) return text
  let clause = ''
  for (const match of text.slice(0, width + 1).matchAll(CLAUSE)) {
    const next = text.slice(0, match.index)
    if (nameWidthOf(next) > width) break
    // Ends with the first clause that is long enough, and takes a limit right after it along while there is room.
    if (clause === '' ? nameWidthOf(next) >= width / 2 : limits(text.slice(clause.length, match.index))) clause = next
  }
  if (clause !== '') return closed(clause).replace(ENDING, '')
  // By spaces where the line has them; a word wider than the name, or a script without spaces, by its own words.
  let said = fit(text.split(/(?<=\s)/), width + 1).trimEnd()
  if (nameWidthOf(said) > width) said = said.slice(0, said.lastIndexOf(' '))
  if (nameWidthOf(said) < width / 2) {
    const pieces = fit(segments(text.slice(0, width * 4), 'word'), width).trimEnd()
    if (nameWidthOf(pieces) > nameWidthOf(said)) said = pieces
  }
  if (nameWidthOf(said) < width / 4) return `${fit(segments(text.slice(0, width * 8), 'grapheme'), width - 1)}…`
  const end = ended(said, text.slice(said.length))
  // A thought that is whole with one more word takes it, rather than lose its verb for a letter too many.
  const longer = end === said ? '' : text.slice(0, said.length + 1 + text.slice(said.length + 1).search(/\s|$/))
  return longer !== '' && nameWidthOf(longer) <= width + SLACK && ended(longer, text.slice(longer.length)) === longer ? longer : end
}

/** Written small on purpose, so a name that begins with one is not given a capital. */
const SMALL = new Set(['npm', 'npx', 'pnpm', 'tsc', 'eslint', 'curl', 'ssh', 'feat', 'chore'])
/** A command somebody typed as their message: its first word is a program's name. */
const COMMAND = /&&|\|\||\s\|\s|\s--?[a-z]/

const capital = (name: string): string => {
  if (COMMAND.test(name)) return name
  const word = /^\p{Ll}[\p{Ll}\p{M}'’]*(?=[\s,?？:]|$)/u.exec(name)?.[0]
  return word && !SMALL.has(word) ? name[0]!.toLocaleUpperCase('en') + name.slice(1) : name
}

/** A name the desk made once and is asked to name again keeps what it said about its own end. */
const MADE = /^(.*[^\s…])(…[?？؟]?(?: \([^()\s]{1,30}\))?)$/u

/** `left`: the line itself was cut, so where it ends is no end. */
const named = (line: string, left = false): string => {
  const whole = shortRefs(plain(line))
  if (whole === '') return ''
  const made = !left && nameWidthOf(whole) <= CHAT_NAME_WIDTH + SLACK ? MADE.exec(whole) : null
  if (made) return `${named(made[1]!)}${made[2]!}`
  // An error line is said as it stands: "Error" there is no word to look past, and neither is what follows it.
  const pasted = ERROR.test(whole) || CODE.test(whole)
  const { text, refs, after = '' }: Ask = pasted ? { text: whole.replace(/[\s{;,]+$/, '') || whole, refs: [] } : chosen(whole)
  const said = (text || whole).replace(/^(["'“])([^"'“”]+)["'”]$/u, '$2')
  const mark = pasted ? '' : /[?？؟]$/u.exec(said)?.[0] ?? '', words = mark ? said.slice(0, -1).trimEnd() : said
  const open = !pasted && (left || whole.endsWith('…')) && whole.replace(/…$/, '').trimEnd().endsWith(words)
  /** An ellipsis where what was left out takes something back. */
  const end = (name: string): string => {
    if (pasted || name.endsWith('…')) return ''
    const rest = words.startsWith(name) ? words.slice(name.length) : ''
    const more = /[\p{L}\p{N}]/u.test(rest) || open || after !== ''
    return more && claims(name) || limits(rest) || LIMITS_BEFORE(after) || whole.endsWith('…') ? '…' : ''
  }
  /** As much of the words as fits in `width` with what has to be said at their end. */
  const within = (width: number, marked = mark): string => {
    let name = cut(words, width, open, SLACK - marked.length)
    for (;;) {
      const full = `${name}${end(name)}${marked}`
      if (nameWidthOf(full) <= width + SLACK || !name.includes(' ')) return full
      name = ended(name.slice(0, name.lastIndexOf(' ')))
    }
  }
  let name = within(CHAT_NAME_WIDTH)
  const lost = name === words && words === whole ? undefined : refs.find((ref) => !name.includes(ref))
  if (lost && nameWidthOf(lost) <= CHAT_NAME_WIDTH / 2) {
    const tail = ` (${lost})`
    name = `${within(CHAT_NAME_WIDTH - nameWidthOf(tail), '')}${tail}`
  }
  return pasted || (!/\s/.test(whole) && whole !== plain(line)) ? name : capital(name)
}

/** The same few hundred rows are named again on every draw of a list. */
const NAMES_KEPT = 4_000
const names = new Map<string, string>()

/** The short name of a chat, from a line its person wrote; `left` where only the start of that line was kept. Empty only for a line that shows nothing. */
export const chatNameOf = (words: string, left = false): string => {
  const line = words.length > READ * 2 ? words.slice(0, READ * 2) : words, key = left ? `${line}\n` : line
  const known = names.get(key)
  if (known !== undefined) return known
  const name = named(line, left)
  if (names.size >= NAMES_KEPT) names.clear()
  names.set(key, name)
  return name
}

// ---------------------------------------------------- the line that says it

const ERROR = /^(?:\[?[\d:.,TZ+ -]{8,32}\]?\s+)?(?:(?:Uncaught |Unhandled )?(?:[\w$]+\.)*[A-Z]\w*(?:Error|Exception|Panic)\b|(?:error|fatal|panic)(?:\[\w+\]|\s[A-Z]+\d+)?:|E\d{3,5}\b)/
const LOG = /^(?:\[?\d{4}-\d\d-\d\d[T ]\d\d:\d\d|\[?\d\d:\d\d:\d\d|\[?(?:ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE|FATAL)\b[\] :|]|(?:npm|pnpm|yarn) (?:ERR!|WARN|error|notice)|Traceback \(most recent call last\)|File ".*", line \d+|at \S+.*[(:/]\S*\d+\)?$|(?:diff --git|index [0-9a-f]+\.\.|@@ |\+\+\+ |--- \S))/
const SHELL = /^(?:[$%❯➜]\s+\S|[\w.-]+@[\w.-]+[^\s]*[ :].*[$%#]\s|(?:git|npm|npx|pnpm|yarn|pip|cargo|docker|kubectl|brew) [a-z][\w:-]*(?: (?:-{1,2}[\w=./:-]+|[\w-]*[./@:][\w./@:-]*))*$)/
const CODE = /^(?:(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b.*\(|(?:export\s+)?(?:const|let|var)\s+[\w$[{][^=]*=|(?:export\s+)?(?:abstract\s+)?class\s+\w+[^.]*[{:]$|import\s.+\sfrom\s+['"]|from\s+[\w.]+\s+import\b|def\s+\w+\(|#include\s*[<"]|<\/?[A-Za-z][^>]*>\s*(?:<|$)|<[A-Za-z][^>]*(?:=|\/)[^>]*>|[\])}]+[;,)]*$|[[{]$|\/\/|"[\w-]+"\s*:|(?:SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE)\s)|[;{]$|^return\b.*[;({[]|^import\s+[\w.]+(?:\s+as\s+\w+|;)$|^[\w.]+\s*=\s*[\w.]+\(|^[\w.]+\(.*\)[;:]?$|=>\s*[{(]/

type Kind = 'prose' | 'error' | 'log' | 'code' | 'link' | 'quote'
interface Line { readonly text: string; kind: Kind; readonly fenced: boolean; /** An empty line came after it. */ last?: boolean }

const kindOf = (text: string): Kind =>
  /^@?\S+$/.test(text) && (/^https?:\/\//i.test(text) || pathName(text) !== text) ? 'link'
    : ERROR.test(text) ? 'error' : LOG.test(text) || SHELL.test(text) ? 'log' : CODE.test(text) ? 'code' : /^>\s/.test(text) ? 'quote' : 'prose'

/** A pasted block is one thing: what a command printed under it, and the odd plain line inside a log, belong to it. */
const settle = (block: readonly Line[]): void => {
  const shell = block.findIndex((line) => SHELL.test(line.text))
  if (shell !== -1) for (const line of block.slice(shell + 1)) if (line.kind === 'prose') line.kind = 'log'
  const pasted = block.filter((line) => line.kind !== 'prose' && line.kind !== 'link' && line.kind !== 'quote').length
  if (block.length < 3 || pasted * 2 < block.length) return
  for (const [at, line] of block.entries()) {
    if (line.kind !== 'prose' || (at === 0 && /[:：?？]$/u.test(line.text)) || (at === block.length - 1 && /[?？]$/u.test(line.text))) continue
    // Prose right after a block of code with no blank line between them is still the person's.
    if (block.slice(at).every((one) => one.kind === 'prose')) break
    line.kind = 'log'
  }
}

/** Whether a whole message is a greeting or a thank-you, and asks for nothing yet. */
export const isMannersOnly = (text: string): boolean => {
  const said = text.split('\n').flatMap((line) => sentencesOf(plain(line))).filter((one) => /[\p{L}\p{N}]/u.test(one))
  return said.length > 0 && said.every(mannersOnly)
}

/** Where a line that gets an ellipsis is cut, so that it is still there when the line is kept at 120 characters. */
const KEPT = 110

/** Words that say what kind of text comes next, not what the chat is about. */
const LABEL = /^(?:continue|proceed|start|thanks?|help|goals?|summary|request|prompt|title|subject|todos?|requirements?|features?|motivation|intro(?:duction)?|notes?|purpose|objectives?|scope|role|scenario|situation|examples?|input|data|config|environment|hey|morning|evening|everyone|team|update|status|任务|任務|需求|背景|目标|目標|说明|說明|概述|要求|你好|早)$/iu
const JOB = /(?<!\p{L})(?:review|implement|explain|trace)(?!\p{L})/iu, AT_SOMETHING = /(?<!\p{L})(?:this|that|these|those|it|its|here|below|above|following|attached|help|me|my|you|your|i)(?!\p{L})/iu

/** A short first line with an empty line under it is a title somebody wrote, unless it greets, points or only labels. */
const isHeading = (line: string): boolean => {
  if (nameWidthOf(line) > CHAT_NAME_WIDTH || /[:：,，]$/u.test(line) || mannersOnly(line) || isBackground(line)) return false
  const { text } = askOf(line), word = !/\s/.test(text)
  if (word && !WIDE.test(text)) return text === line && /^\p{L}{4,}$/u.test(text) && !LABEL.test(text) && !POINTING.has(text.toLowerCase())
  return !LABEL.test(text) && (!pointsOnly(text) || JOB.test(text) && !AT_SOMETHING.test(text))
}

/**
 * The line of a message that says what its chat is about, whole and as it was typed. A message of one line is that
 * line; a longer one is read past its greeting and around what was pasted into it.
 */
export const tellingLine = (text: string): string => {
  const all = text.split('\n')
  const read = all.length > HEAD_LINES + TAIL_LINES ? [...all.slice(0, HEAD_LINES), ...all.slice(-TAIL_LINES)] : all
  const lines: Line[] = []
  let block: Line[] = [], fence = false
  const end = (): void => { settle(block); block = [] }
  for (const raw of read) {
    const line = raw.trim()
    if (/^(?:```|~~~)/.test(line)) { end(); fence = !fence; continue }
    if (line === '') { const before = lines.at(-1); if (before) before.last = true; end(); continue }
    const seen = line.slice(0, READ)
    const kind = kindOf(seen)
    const one: Line = { text: line, kind: fence && (kind === 'prose' || kind === 'link') ? 'code' : kind, fenced: fence }
    lines.push(one)
    if (!fence) block.push(one)
  }
  end()
  const first = lines[0]
  if (!first) return read.find((line) => line.trim() !== '')?.trim() ?? ''
  if (lines.length === 1) return first.text
  /** The line, and that there is more where what comes under it can take something back. */
  const said = (at: number): string => {
    const { text, last } = lines[at]!, next = lines.slice(at + 1).find((line) => line.kind === 'prose')
    const limited = next !== undefined && LIMITS_BEFORE(shortRefs(plain(next.text)))
    // Right under it, it is one ask typed on two lines, and the limit itself can be read out.
    if (limited && !last && next === lines[at + 1] && !LIST_MARK.test(next.text)) return `${text} ${next.text}`
    if (/…$/.test(text) || !limited && !(at < lines.length - 1 && claims(shortRefs(plain(text))))) return text
    return `${text.length > KEPT ? text.slice(0, KEPT).replace(/\s+\S*$/, '') : text}…`
  }
  if (first.last && first.kind === 'prose' && isHeading(shortRefs(plain(first.text)))) return said(0)
  let background: Line | undefined, points: Line | undefined
  const budget = { clauses: CLAUSES }
  for (const [at, line] of lines.entries()) {
    if (line.kind !== 'prose') continue
    const words = shortRefs(plain(line.text))
    if (!/[\p{L}\p{N}]/u.test(words)) continue
    const { weight } = chosen(words, budget)
    if (weight === 'says') return said(at)
    if (weight === 'background') background ??= line
    else if (!mannersOnly(words)) points ??= line
  }
  const of = (kind: Kind): Line | undefined => lines.find((line) => line.kind === kind && /[\p{L}\p{N}]/u.test(line.text))
  const found = of('error') ?? background ?? of('quote')
  if (found) return found.text
  const link = of('link')
  if (link) return points ? (lines.indexOf(link) < lines.indexOf(points) ? `${link.text} ${points.text}` : `${points.text} ${link.text}`) : link.text
  return (of('log') ?? of('code') ?? points ?? first).text
}
