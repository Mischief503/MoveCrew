# The customer side (Oct 28)

Richie's words: "I want there to be a customer side as well . Where they have a profile . Then they can have the app on
there phone if they would like and pay with google pay"; asked how they get in: "They open the app and sign in with their
gmail . Their move will already be link to their gmail"; and what they do: accept their quote, follow move day, sign
forms ahead, tip the crew, and "They should also be auto took to the review page for the company they book through after
the move is complete". Then (Nov 7): "the tip should come before the final bill .give a sub total then ask for a tip
then give the final total. Then the customer should see who their moving service was done by and should have a way to
book another move . Then they can enter their items and summit to the company . The date can just be the range of days
they can move . Then the company can contact them back to confirm the booking"; the tip step goes everywhere the bill
is paid.

## How a customer gets in

- The office (or the call center) puts the customer's email on the quote or the job: **Email (they sign in with it to
  see their move)**. That's the link: nothing else to set up per customer.
- The customer opens the MoveCrew website on their phone (`https://mischief503.github.io/MoveCrew/`, also shown in Setup ›
  Customer app) and signs in with **Continue with Google** (once Google sign-in is set up, see SETUP-google-signin.md)
  or with a 6-digit code sent to their email (works now).
- A Gmail address matches with or without dots or a +tag, on gmail.com or googlemail.com (`emailKey`, the same in the
  app and the server).
- On a job, **Text them the app** sends the address and the email to sign in with, from the company line.
- They can put it on their home screen like an app (Profile › Get the app: Chrome's Install or Add to Home screen on
  Android; Share › Add to Home Screen in Safari on an iPhone). Nothing comes from a store.
- Someone who works for a company and has a move of their own: More › **My moves**, and Profile › **Back to work**.
- An email with no move yet: the app says to ask the moving company to put that email on the move.

## What they see and do

Three tabs: **My move**, **Pay**, **Profile**. More than one move (or more than one company): the one that needs them
most first, and a list of the rest.

- **The quote**: the day, the arrival time, the addresses, the movers, trucks and hours, the price (and the estimated
  top price on hourly moves), the price lines and what's moving. **Book my move** (Options › Customers book their own
  quote): the day must not have passed, and there must still be room on the trucks then. It's booked with no truck:
  dispatch adds the truck and crew (Needs scheduling), and the owner and dispatch get a text when the company line is
  set up. Since Nov 17: the price is good until the day the quote says (Rate card › Quotes are good for, 30 days to
  start), and after it the app says "This price was good until … Call or text us for a new one." and won't book it;
  a lead with no price yet says "Your price isn't set yet" and has nothing to book (the server refuses both too).
- **A walk-through** (Nov 17): when the office or the call center sets a video or voice call walk-through from Sales,
  their move shows "Your video walk-through: Wednesday, November 18 at 10:00 AM. Dee will video call you then." until
  it's done. Since Nov 19 a video walk-through has its own link (walk.html on the website, no sign-in): the text has
  it, and from half an hour before, their move shows **Join the video walk-through**. The page says the call is
  recorded for the moving crew before they join (VIDEO-WALKTHROUGHS.md).
- **The deposit**: straight after booking, when the company takes deposits.
- **Forms to sign ahead**: the required forms marked **Customer signs ahead** in Setup › Forms to sign (a sample
  moving agreement is one tap away there). Signed ahead, the crew isn't asked for them at the end. The delivery receipt
  stays with the crew.
- **A bigger crew** (more movers on the move than quoted, Oct 29): **Sign for your bigger crew**, with the movers and
  their rate, until the crew starts loading (on move day too); otherwise the lead gets it on their phone at Start
  loading, never at Start job (Richie: "Having them sign on the crews side of the app before we start doesnt make sense
  we are not with the customer yet"). See PRICING.md, A bigger crew.
- **Move day**: the crew on the way (about when, from the arrival time at Start job), loading, on the road, unloading,
  finishing up, as the lead taps them.
- **The bill**, once the move is done (Nov 7): **Subtotal** (the bill, after what's paid), then **Add a tip for your
  crew** (No tip, 10, 15 or 20% of the whole bill, or Other), then the **Final total** and **Pay $…**, which waits until
  they pick (No tip is a pick). Options › Tips for the crew. The tip goes to the movers on the job, apart from the bill,
  split the way Payroll settings say (by hours on the job, evenly, or by the crew lead; see [PAYROLL.md](PAYROLL.md)). The crew's and the office's Collect payment ask the same way (the customer picks on the crew's phone),
  for every way to pay: a card on file, a card typed in, a pay link (the tip its own line on the page) and cash.
- **Who moved them** (Nov 7): once the move is done, **Your move was done by**: the company, the lead and the crew size
  with the date, the company's number with Call and Text, and **Book another move**.
- **Book another move** (Nov 7): the pickup (it starts as the last drop-off) and the drop-off, the **first and last day**
  they can move (any day between works; within three months of each other and the next year), what's moving (the
  company's own item list, room by room, + and −, and a search), a note, their name and phone; **Send to <company>**.
  It reaches the company as a lead (`status:'lead'`, `req:{at, by:'customer', key, from, to, note}`, source Customer
  app, no date), priced from those items the way the app prices it; the office gets a text (Setup › Texts › Move
  requests from customers) and Today's **Move request: <name>** with the days, until its quote is saved. The office
  calls back, sets the day, builds the quote and books it; the customer's app shows it as Requested, then the quote to
  book. Three a day per customer per company.
- **The review page**: once the move is done and paid, the app thanks them, counts down 5 seconds and opens the
  company's review page (Setup › Customer app › Review page), once. "Not now" isn't asked again.
- **Profile**: their name and phone (kept on their account and put on their open moves) and the email they sign in with.
- Never shown: the crew's pay, the costs, job notes, crew notes, the activity, the crew's names (only the lead's first
  name and how many movers).

## Paying with Google Pay

Pay opens the company's **Stripe page** (Stripe Checkout, on the company's own Stripe account or MoveCrew's): Google Pay
on Android phones with a card in Google Wallet, Apple Pay on iPhones, or a card. It needs nothing in the code; Google
Pay has to be on in Stripe › Settings › Payment methods (on by default for most accounts). The page comes back to the
app, which brings the move up to date and says thank you.

- What's owed is worked out on the server, never taken from the app: the deposit on a booked move, the bill on a done
  one. An out-of-date screen is shown the new amount instead of being charged.
- The page is kept like a pay link (pay_links, `created_by` "customer (app)"): a cash payment or a newer page closes it,
  so the bill can't be paid twice. Its code never works as a pay link, and the office's pay link never hands it out.
- The tip is its own line on the page. The payment says how much (metadata `tally_tip`), the ledger keeps it in its
  source (`cust;tip=<cents>`), and the job's payment carries it as `tip`: it never counts toward the bill. A refund or a
  dispute comes off the bill's part first, then the tip's (an `rt_` line).
- The same on the crew's and the office's payments since Nov 7: the app sends `tip` (dollars) beside `amount` (the
  bill's part) to `pay_intent`, `pay_saved` and `pay_link`; the server takes it only on a done or paid job with a crew,
  with tips on, up to $500 or the bill (`tipCents`), charges both in one payment (`tally_tip` on Stripe, `tip_money` on
  Square, a second line on a pay link's page) and writes the ledger's source as `card;tip=…`, `saved;tip=…` or
  `link;tip=…`. Cash keeps it as `tip` on the payment the phone saves.

## Where it lives

- The app: the customer module in `web/index.html` (`custMoveOf`, `renderMyMove`, `renderMyPay`, `renderMyProfile`, the
  `cs:` sheets), and in the hosted back end `window.tallyCust` (their moves through the Edge Function).
- The server: the Edge Function's customer actions (`cust_list`, which also lists each company with its number and
  item list for Book another move, `cust_book`, `cust_sign`, `cust_pay`, `cust_check`, `cust_reviewed`, `cust_profile`,
  `cust_request`; and the office's `invite_app`). A customer is none of a company's people, so they
  never touch the database directly: the function checks their sign-in (a confirmed email) and that each move has
  that email. No new tables, no SQL to run.
- The website: `.github/workflows/website.yml` and `scripts/prepare_site.py` put `web/` on GitHub Pages on every push,
  once Pages is on for the repository (Settings › Pages › Build and deployment › Source: **GitHub Actions**; until
  then the workflow only says so).
- Tests: `tests/ui/cust.js` (both editions), `tests/ui/cust-hosted.js`, `tests/function/cust.ts`.

## Movers near the new home (Dec 16)

Richie, planning the customer ad: "That app suggest a new company in the area of the new house"; then, asked which
companies: only the ones that opt in.

- On a finished move (as **Your move was done by** shows), when the new home is farther from the company's shop than
  Options › **Show customers other MoveCrew movers** says (25 miles to start; the quote's drive back to the shop,
  else a straight line from the shop's place, else the move's miles), the customer app shows **Movers near your new
  home**: "Moving again from Dripping Springs?", up to three MoveCrew companies within 60 miles of the new home, nearest
  first, each with about how far it is, **Call** (its company line, else its owner's phone) and **Ask for a quote**.
- Only companies that asked to be suggested: Options › **Suggest us to customers moving near us** (off to start), with
  their shop's place (Setup › Company; the owner's phone looks it up, as for the call center's map). Test companies are
  suggested only to a test company's customers.
- **Ask for a quote** opens Book another move for that company, from the new home, with its own item list. It reaches
  that company as a lead (source "MoveCrew customer app", "Move request from MoveCrew's customer app (they moved near
  you)"), with the customer's email, so it shows in their app like any other request; its office gets a text from its
  line ("… found you in MoveCrew's customer app (they just moved near you) and asked for a move …").
- The server: `cust_near` (where the new home is comes from the app's geocode) and `cust_request` with `to_org`, which
  is refused unless that company asked to be suggested. In the claude.ai copy the call center's three sample companies
  stand in, and a request to one is only pretended.

## A thumbs up for a good customer (Dec 16)

Richie: "the crew lead can leave reviews for the customer so the next company can see if they are a good customer";
then: a thumbs up only, no thumbs down, and customers don't see it.

- After the move (Complete or Paid), the crew lead's card and the office's job sheet have **Good customer?** with
  **Thumbs up** ("Thumbs up given" once tapped; tap again to take it back). It's kept on the job (`thumb {by, at, pk, ek}`:
  the phone's last 10 digits and the email key, to match the customer by) and goes in the activity.
- When that customer asks for another move, their Sales card and the top of their job sheet say **Good customer · 2
  thumbs up from MoveCrew crews, the last in November 2026**. The hosted app asks the server (`thumbs`, for the office
  and the call center), which counts every MoveCrew company's thumbs up for that phone or email, never saying which
  company, crew or job; the claude.ai copy counts its own jobs ("from your crews"). Test jobs don't count. Only the office
  and the call center see the count, not the crew. One reads "a thumbs up from a MoveCrew crew, in November 2026".
- Customers never see it (their copy of a move doesn't carry it). The company's privacy page says so: other MoveCrew
  movers can see how many thumbs up a customer has had, not who gave them; and that movers near a new home may be shown.
- Options › **Thumbs up for good customers** (on to start).

## Find another mover (Dec 16)

Richie: "During the box a new move process should have a option to search new companies".

- Book another move starts with **Your mover**: the company from before ("Your mover from before"), or the mover they
  asked from Movers near your new home, with **Find another mover** (or **Change**).
- Find another mover lists the MoveCrew movers within 60 miles of the pickup, nearest first ("MoveCrew movers near your
  pickup in Dripping Springs"), each with about how far it is and its town, and **Choose**. The search box finds movers
  by name or town (a name anywhere, nearest first). Only companies that asked to be listed (Options › **Suggest us to
  customers moving near us**), never their own company; test companies only for a test company's customers; ten at most.
  With another mover chosen, the mover from before is first in the list, to go back.
- Choosing a mover switches the request to it: its own item list, and what they picked carries over by name (what it
  doesn't list is called out: "Hill Country Movers doesn't list one of the things you picked"). The lead there says
  "Move request from MoveCrew's customer app (they found you in a search)", and its office is texted "… found you in
  MoveCrew's customer app and asked for a move …".
- It's there when their company has Options › **Show customers other MoveCrew movers** on (the switch also covers the
  movers near a new home; on to start). The hosted app asks the server (`cust_movers`, with where the pickup is from the
  map lookup and the words); `cust_list` tells the app whether the company has it on (`others`). The claude.ai copy
  searches its sample companies, and a request to one is only pretended.
- The privacy page's **Other MoveCrew movers** says so, and what a mover gets when asked for a quote.

## Copy the last move's inventory (Dec 16)

Richie: "During the book a new move process it should ask them if they want to copy their last inventory and then right
after that should ask if they need to edit the inventory . This makes it easier on customer to do inventory".

- When the move they book again from had an inventory, **What's moving** asks first: **Copy your last move's
  inventory?** ("Last time: 1 × Sofa (3-seat), … 14 items in all."), **Yes, copy it** or **No, start fresh**.
- Copied (by name, onto the mover's own list; what isn't on it is named, to put in the note), it asks right after:
  **Need to change anything?** with the list. **No, it's right** keeps it (**From your last move**, with **Edit**);
  **Yes, edit it** opens the rooms with the counts in. Start fresh opens the rooms empty.
- Send before answering says "Copy your last move's inventory, or start fresh." A last move with no inventory: no
  question, just the rooms.
- Each bedroom is its own room (Dec 16, see [PRICING.md](PRICING.md#each-bedroom-its-own-room-dec-16)): Book another
  move lists Master bedroom, Bedroom 2 and Bedroom 3 with **+ Add a bedroom**; a copied move that was split brings its
  bedrooms ("Last time: … Master bedroom: 1 × Queen bed. Bedroom 2: 1 × Dresser."), and one that wasn't puts its
  Bedroom things in the Master bedroom. The customer app's What's moving reads a split move room by room.
- Tests: `tests/ui/lastinv.js` and `tests/ui/findmover.js` (both editions; findmover's hosted part only with the
  supabase build), `tests/function/cust.ts` (cust_movers, a request via a search), and the Book another move parts of
  `cust.js`, `cust-hosted.js`, `iphone.js`, `thumbs.js`.

## Not built yet

- A Play Store listing for customers (the home-screen app needs none).
- Live truck location for the customer (move day shows the steps the lead taps).
- Customers rescheduling or cancelling in the app (they call or text the company).
- A request picking a day itself: the customer gives the days that work, and the office sets the day when they call.
- Tips in Reports and the crew's pay.
