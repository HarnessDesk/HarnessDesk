# Device kinds: a phone, and a browser that only reads

Everything that paired with this computer used to be a phone: one table of
calls, and the person's default grants (read, run, answer). A paired device
now has a kind, and a browser is held to reading. This page is the rule, what
each kind may do, and what the desk keeps. The code is `packages/phone-link`
(the registry and the session), `packages/server/src/browser-device.ts` (a
browser's table and what it is sent) and `packages/server/src/phone-link.ts`.

## The one rule

**The kind is fixed when the person presses the button at the computer. It
travels inside the code that button made. What a device says about itself can
get it refused, and nothing else.**

- Settings › Mobile has one button per kind: **Show code** for a phone and
  **Show link** for a browser. The desk keeps the kind beside the code's
  one-time secret (`DeviceRegistry.issueOffer`).
- A device that pairs with a secret becomes the kind kept with it. A device
  that claims nothing gets the code's kind.
- A device may say what it is as it pairs (`EnrollMessage.kind`). A claim that
  is not the code's kind is refused with `code-rejected`. It is compared after
  the secret matches and before the code is spent
  (`DeviceRegistry.redeemOffer`), so the code stays good for the right device.
  The person is not asked and nothing is recorded for them.
- A kind never changes after pairing. To change it, remove the device and
  pair again. A device already paired here as one kind that shows a code of
  another is refused the same way, before the code is spent, and keeps what it
  had: a paired phone handed a browser's link stays the phone it was.

## The code

- A desk that knows kinds writes `kind` on every code, a phone's included
  (`PairingOffer.kind`). A code with no kind comes from an older desk.
- One code is live at a time, across kinds. Making one of either kind retires
  the other, and the page that showed it says it was replaced.
- A browser's link can be made only while this computer is signed in and
  Reachable from your phone is on. It carries the account's invite and no
  address on this network: a browser reaches the computer through the
  account's relay and no other way. The invite is asked for as a browser's, so
  the account links the device as one.
- The desk holds a browser to that way in (`EndpointDeps.nearby`). On this
  network a browser's link pairs nothing and stays good, and a paired browser
  does not sign in. It is not told it is unpaired, since its key is still good
  through the relay. So ending a browser's account link ends its reading.

## What each kind may do

| | Phone | Browser |
|---|---|---|
| Reading (`read`) | when allowed | when allowed |
| Starting and stopping work (`run`) | when allowed | never |
| Answering (`answer`) | when allowed | never |
| Use apps (`screen`) | per phone, at the desk | never |

- **Granted at pairing.** A phone gets the person's default grants, as before.
  A browser gets exactly `read`, whatever the defaults are.
- **A ceiling.** Each kind has the most it can ever hold (`KIND_CEILING`). It
  is applied when the person allows a device, whenever grants are changed, in
  the registry itself, and when the device file is read, so no caller and no
  restored file can widen a device.
- **A table of its own.** A grant is not enough to hold a kind to less. Each
  kind has its own list of calls and topics, chosen for every call from the
  device as the registry holds it then. A call outside it answers
  `notOnPhoneSurface` before anything of the request is read.

A browser's table is `workspace/read`, `workspace/team/run/read`,
`workspace/team/changes`, and `phone/unpair` for itself; it hears the
`workspace` topic. No notification is sent to a browser. Its `workspace/read`
is run with nothing asked (`browserParams`): the call's one option has the desk
read usage again, for a section a browser is never sent.

### What a browser is told of the work

A browser's page is served by the account's site, so it is sent less than a
phone's app. Its `workspace/read` and its `workspace` event are one
projection, built by naming what goes in (`browserWorkSnapshot`):

- the desk's name;
- for each row: `id`, `kind`, `title`, `project`, `archived`, `phase`, `line`,
  `updatedAt`, and a Team's run as `{ id, state, needs }`.

Nothing else of the phone's snapshot reaches a browser: not usage, the Lead's
board, its autonomy table or memory, models, agents, plugin jobs, a seat or a
cost. The event ring holds one payload per event, the phone's, so a browser's
event is cut from it for each connection as it is sent and again on resume,
and a repeat that changes nothing for that browser is not sent.

A Team's run page (`workspace/team/run/read`) is cut the same way
(`browserTeamRun`, type `BrowserTeamRun`): the phone's page field by field,
without the name of whoever started the Run (`startedByName`) and without
each need's `session` and `request`, the ids the answer calls take and a
browser can never make. A field added to the phone's page later reaches no
browser unless it is named there. The one answer a browser gets whole is the
Team's change (`workspace/team/changes`): that is the content the person
asked to read, and it carries nothing about anything else.

## What the desk says to a device

`enroll.ok` and `auth.ok` say the `kind` and the `tiers` the desk holds the
device as. A page that is not told it is a browser with exactly `read` shows
nothing and removes itself.

## What the desk keeps

- **The device file** (`phone-devices.json`). `devices` holds phones only.
  Every other device, and every entry of a kind this build does not know, is in
  a second list, `others`. A build from before kinds reads `devices` alone, so
  it can never load a browser as a phone. When such a build rewrites the file
  it drops `others`: a downgrade forgets browsers. A forgotten browser is
  refused as not paired.
- **A kind this build does not know** is written back as the JSON it was. It
  gets no access and no row, is not counted, and is not told it is unpaired,
  which would have it delete a key that is still good on the build that made
  it.
- **Eight devices in all**, phones and browsers together.
- A device stored with no kind is a phone, with the grants it has. Nothing of
  a device paired before kinds is rewritten.

## When a browser goes

- The person removes it in Settings › Mobile, or it removes itself: as a
  phone.
- The account ends its link: the desk drops the browser from its list, since
  it has no other way in. The relay says so when it happens, to a desk that is
  connected then. A desk that was not (asleep, off the network, closed) learns
  it from the account's list, which names every device the account links to
  this computer, browsers beside phones. Nothing in the list says which is
  which; the desk goes by its own record of the kind. A browser is dropped
  when a read asked after it paired does not name it, and when the list named
  it before and no longer does. A read that began before the browser paired,
  a status older than its link and a read that fails drop nothing.
- This computer signs out: every browser is dropped. That is a sign-out made
  here, one the account made from elsewhere, and one made while Mobile was
  off, which the link hears as it starts.
- A sign-in the desk still holds and cannot use at the moment is not a
  sign-out, and drops nothing: storage it could not open, or an account it
  could not read yet. The account's status says so (`held`).
- A phone keeps its pairing on this network through all of these, as before.
- Use apps counts phones only. A paired browser does not keep that switch on
  after the last phone is removed, and is not a phone whose leaving turns it
  off.

## The account's own list

The account's list of what it links to this computer (Settings › Mobile, and
the count in the account menu) names every device it links, phones and
browsers alike, and says of none which it is. This computer's device list
does. So the host joins the two by the device's id before the list reaches the
window (`accountForWindow`, `packages/server/src/linked-devices.ts`): from the
phone link's live list while Mobile is on, and from the saved list, which it
only reads, while Mobile is off.

- While every entry is a phone the list is **Linked phones**, as it always
  was. Once one is not, it is **Linked devices**, and each row says in a word
  what it is: Phone, Browser or Device.
- A device the account links that this computer has no record of gets no kind.
  The page calls it a device, never a phone.
- Unlink is the same act for every kind.

## What is not here yet

A third kind is named on the wire (`assistant`) and has no table in this
build: nothing pairs as one.
