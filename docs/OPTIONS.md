# Options: what the owner can switch on and off

**Setup › Options** has 69 switches, in nine groups. They apply to everyone in the company and save
as soon as they're flipped. Each switch also sits in the Setup section it belongs to, so the Rate
card has the pricing switches, Roles has what crew, leads and dispatch can do, and so on. Only the
owner can change them.

All of them start on, except **Photos before finishing**, **Office approves new quotes from the crew**,
**Follow-up texts for quotes**, **Dispatch can give refunds**, **Overnight per diem**, **Suggest us to customers moving near us**, **Valuation coverage**, **Card fee on credit cards**, **Cash discount**, **Close out jobs** and **Sales tax** (it starts on only when a tax % is set). The **Options** row in Setup shows how many are on, and the search box at the top of
Setup finds a switch by name.

Switching something off hides it from the screens; it doesn't delete anything. Switched back on,
the old notes, tallies, photos and settings are still there.

## Setup, and the guide for a new company

Setup (in More) opens with **Set up MoveCrew** and **Options**, then the rest in nine groups: **Your company**
(Company, Membership), **Prices and quotes** (Rate card, Inventory catalog, Materials and job costs, Bid accuracy),
**Trucks and storage** (Fleet and drivers, Storage), **People** (Employees, App access, Roles, Time clock), **Sales**
(Lead sources, Get a quote form, Sales texts, Call script, Sales commission), **Jobs and paperwork** (Forms to sign,
Custom job fields), **Customers and payments** (Customer app, Payments, Saved payment methods), **Texts and calls**
and **Your data**. More's Work list starts with Job history and ends with Field view; a new quote is the round **+**
button. On a computer the side list has every screen, so More has only what isn't there (Set up MoveCrew, Options,
and the You rows).

**Set up MoveCrew** walks a new company's owner through twelve steps, in order: the company and shop address, the
prices, the trucks, the things you move, the crew and office, signing in, the forms customers sign, card payments,
Options, the customer app, texts and the company line, and a first quote. Each step has a button for the screen it's
on. A step ticks itself off when MoveCrew can tell (a shop address; rates, trucks or a crew list of the company's own;
card payments ready; a review page; a company line; a first real job); the owner marks the others done, and that is
saved for the whole company. The owner's Today shows how far along it is, with **Continue**, until all twelve are done
or the owner taps **Don't show it on Today**; More › Company has it too until it's done. Nov 29 (batch 18).

## Crew and field

| Switch | Off means |
|---|---|
| Arrival text at Start job | **Start job** just starts the clock; no text to the customer. |
| Crew confirm their jobs | No **Confirm I'll be there**. Job messages lists the jobs as Booked, texts stop asking to confirm, the evening text is a plain reminder, the office summary leaves confirmations out, and **Remind** is refused. |
| Load tally | No MoveCrew on the job card or on Today. |
| Quick updates | No *On my way* / *Arrived at pickup* buttons on the job card. |
| Crew members can call the customer | No Call button for crew members. Leads and the office always have it. |
| Crew add materials and costs | Nothing on the job card to add materials or costs with. Materials the office put on the job still show there, to read. The office can still add them on the job sheet. |
| Crew leads make new quotes on site | No **Items different? Make a new quote** on the lead's job card; the office changes quotes on the job sheet. The server refuses a lead's new quote too. See [PRICING.md](PRICING.md#a-new-quote-on-site). |
| Photos before finishing (starts off) | On: **Finish job** waits for a pickup photo and a delivery photo, and opens Photos to take them. |
| Truck down button | No Truck down button for the crew (an alert already open still shows). |
| Thumbs up for good customers | No **Thumbs up** on a finished job (the crew lead's card and the office's job sheet), and no **Good customer** count on the same customer's next lead, quote or job (Dec 16, batch 25). See [CUSTOMERS.md](CUSTOMERS.md#a-thumbs-up-for-a-good-customer-dec-16). |

## Billing out

| Switch | Off means |
|---|---|
| Crew leads collect payment | Leads get the signatures (**Get signatures**) and the job says *The office collects the payment*. The server refuses a lead's card payment or pay link too. |
| Crew leads add charges and credits | No charge or credit box on the lead's bill. |
| Crew leads check storage units | Finish job on a move into storage doesn't ask the lead which units it went into, and the lead's card has no Change: the units stay as booked, and the office changes them on the job (Nov 29). See [STORAGE.md](STORAGE.md#moves-into-storage). |
| Crew leads add movers on site | The lead can't put in a mover joining or leaving; the office still can (the job sheet's Movers on the bill). See [PRICING.md](PRICING.md#movers-joining-or-leaving-on-site). |
| Customer signs for a bigger crew | More movers than quoted are billed without the customer's signature. On: the customer signs for them and their rate in the customer app, or on the lead's phone before loading (not at Start job), and again when someone joins; the job can't be finished until they do (or the owner waives it). See [PRICING.md](PRICING.md#a-bigger-crew-the-customer-signs-for-it). |
| Miles back to the shop by GPS | On a mileage move, the miles back come from the quote; the lead can still change them. |
| Invoices for business customers | No **Bill on an invoice** on quotes. Jobs already billed on an invoice stay that way. See [JOBTYPES.md](JOBTYPES.md#billed-on-an-invoice). |
| Lock the bill once it's signed | A signed bill isn't locked: the crew lead adds charges, credits and materials until the job is paid, and the office changes a paid bill without saying why. On (Nov 30): once the customer signs the bill at the end of the move, or it's paid, only the office changes it, after giving a reason. See [CLOSEOUT.md](CLOSEOUT.md). |

## Time clock

Pay periods, overtime and how tips are split are in Payroll, under HR, not here: see [PAYROLL.md](PAYROLL.md).

| Switch | Off means |
|---|---|
| Time clock | No clock card, nothing to wait for at Start job; everyone on the job is logged on it when it starts. |
| Note for late clock-outs (minutes) | Clocking out long after the last job doesn't need a note. |
| Location while clocked in | The phone doesn't share where the crew is. |
| Everyone clocks in before Start job | The crew lead can start the job without waiting; each person goes on the job when they clock in. (The office's Start job on the job sheet never waits.) |
| Pay the minimum hours | A short job pays the crew the hours it took, not the Rate card's minimum. |

## Quotes and pricing

| Switch | Off means |
|---|---|
| Mileage moves (local radius) | Every move is local, charged by the hour. The quote says why. |
| Count the drive from the shop | The drive to the pickup and back from the delivery isn't charged. |
| Final bill by the clock | New quotes are a flat price: the bill is the quote, with no estimated top price and no drive-back step. |
| Estimated top price (cushion %) | Quotes show no estimated top price. (With it on, it's a guide: the final bill follows the clock even past it.) |
| Deposit to book (%) | Quotes don't ask for a deposit. |
| Sales tax (%) | No tax line. Starts off with no tax % set. |
| Truck and fuel fee ($ per truck) | No truck fee on quotes. |
| Stair fee ($ per flight) | No stair charge, and the quote form drops the stairs box. |
| Packing ($ per box; minutes to pack a dish pack) | No packing on quotes, and the quote form drops the packing box. Dish packs add no packing time (see [PRICING.md](PRICING.md#dish-packs)). |
| Labor-only jobs | No **Labor only** on new quotes. Labor jobs already made stay labor jobs. See [JOBTYPES.md](JOBTYPES.md). |
| Packing days (boxes an hour per packer; minutes to pack a dish pack; $ per box) | No **Packing** on new quotes, no **Pack day needed?** on Price and book and no **Add a packing day** on a move. See [JOBTYPES.md](JOBTYPES.md#a-packing-day). |
| Moves over more than one day (truck held overnight, $ per truck each night) | No **Days** on new quotes or the job sheet. Jobs already over more than one day keep their days. See [MULTIDAY.md](MULTIDAY.md). |
| Overnight per diem ($ each mover each night; who gets it: the company, which books the motel, or the crew's paychecks; from Dec 1, the crew's own amount on their paychecks, 0 for the same) | No per diem on new quotes, and no **The crew stays out overnight**. Starts off. Quotes already made keep theirs, and their motel or paychecks. See [PRICING.md](PRICING.md#the-overnight-per-diem). |
| Valuation coverage ($ for each $1,000 of value, the least a pound, the deductible; starts off) | No Valuation coverage on quotes. On (Nov 30): each quote has Basic (60¢ a pound for each item, no charge) or Full value (what everything is worth, at least the least a pound times the weight, for a charge), on the bill the customer signs and on a damage claim. See [PRICING.md](PRICING.md#valuation-coverage). |
| Long-distance moves | No **Long distance** move type on new quotes, no Long distance part in the Rate card, and no USDOT and MC numbers under Company. Long-distance jobs already made keep it. See [LONGDIST.md](LONGDIST.md). |

The number under a switch (radius, %, $) shows only while the switch is on. See
[PRICING.md](PRICING.md) for how a quote and the final bill are worked out.

## Paperwork, payments, the customer app, texts, office

| Switch | Off means |
|---|---|
| Signatures before payment | No forms are asked for before paying, on the phone or on the server. |
| Pay links and QR codes | No pay link. |
| Typing a card in | No card box. |
| Tap to pay | No Tap to pay on the crew's Android phone; the server refuses one too. See [SETUP-stripe.md](SETUP-stripe.md#tap-to-pay-on-the-crews-phone). |
| Cards on file | Cards aren't kept or charged later. |
| Cash, checks and Zelle | Not offered, unless every other way is off: then it stays, so a payment can always be recorded. |
| Card fee on credit cards (the %, at most 3; starts off) | No card fee. On (Dec 1): a credit card typed in or one on file pays a fee on top of the payment, 3% to start: Stripe says whether it's a credit card, and the customer sees the fee and the total before it's charged, with **Pay another way**. Never on the crew's tip, a debit card, a pay link, tap to pay, Square or autopay. Quotes, the bill the customer signs and the customer app say so. Turning it on turns **Cash discount** off. See [SETUP-stripe.md](SETUP-stripe.md#the-card-fee). |
| Cash discount (the %; starts off) | No cash discount. On (Dec 1): the bill is the card price, and cash, checks and Zelle take a percent off (3% to start), as a credit on the bill when the payment is recorded: Collect payment and the job sheet start at the cash price, and less than all of it takes off its share. Quotes, the bill and the customer app say so. Turning it on turns **Card fee on credit cards** off. See [PRICING.md](PRICING.md#the-card-fee-or-the-cash-discount). |
| Customers book their own quote | The customer app shows the quote but no **Book my move**: "Call or text us to book it." The server refuses a customer's booking too. See [CUSTOMERS.md](CUSTOMERS.md). |
| Show customers other MoveCrew movers (miles from your shop for the movers near a new home; 25 to start) | Your customers see no other movers in the customer app. On (Dec 16): a customer who moves farther than that from your shop sees up to three MoveCrew movers near the new home, and Book another move has **Find another mover**, a search of MoveCrew movers by name or town; only the ones that asked to be listed. See [CUSTOMERS.md](CUSTOMERS.md#movers-near-the-new-home-dec-16) and [Find another mover](CUSTOMERS.md#find-another-mover-dec-16). |
| Suggest us to customers moving near us (starts off) | Your company isn't listed. On (Dec 16): another MoveCrew company's customer who moves within 60 miles of your shop can see you among the movers near their new home, and any MoveCrew customer can find you in Find another mover (by name or town, or near their pickup); they reach you only by asking for a quote (a lead in Sales from "MoveCrew customer app"). Needs your shop address in Setup › Company. |
| Tips for the crew | No tip step when the bill is paid: not in the customer app, not on the crew's or the office's Collect payment (on, Nov 7: Subtotal, then the tip, then the Final total). The server takes no tip either. |
| Text crew when they're put on a job | No assignment texts. |
| Text the crew when a job moves | No texts when a job changes day or time. |
| Texts the evening before | No evening reminders or office summary. |
| Unsigned forms alert | No text to the office about a job waiting on a signature. |
| Short crew alert | No text to the office when a crew lead starts a job with fewer movers than quoted, or someone leaves and it drops below. The office still sees it on Today. |
| Move requests from customers | No text to the office when a customer asks for another move in the customer app (Nov 7). The request still comes in as a lead, and Today still shows it. |
| Damage reports from customers | No text to the office when a customer reports damage in the customer app (Nov 22). The claim is still on the job and on Today. |
| New leads from your website | No text to the office when someone asks for a quote with your Get a quote form (Nov 17). The request still lands in Sales as a new lead. |
| Follow-up texts for quotes (starts off) | On: a quote texted from MoveCrew gets up to three check-ins from the company line, about 1, 3 and 7 days later in the evening, until they book, text back or someone logs a call (Nov 14). Needs the company line and the evening texts. |
| Damage claims | No Damage claims on job sheets, and no Report damage on the crew lead's card or in the customer app. Claims already made stay on their jobs. See [CLAIMS.md](CLAIMS.md). |
| Truck reminders | No dates under each truck in Setup › Fleet, and none on Today. See [CLAIMS.md](CLAIMS.md#truck-reminders). |
| Storage | No Storage part on move job sheets (no Put in storage), no Setup › Storage, and no Storage card in Reports unless there are accounts. Accounts already made stay, and keep being billed. See [STORAGE.md](STORAGE.md). |
| Storage inventory | No inventory: no Inventory tab on a storage account, no Storage inventory on a move into storage or the crew's card, and a unit on Storage opens the account as before (Nov 26). What was taken, and its pictures, is kept for when it's on again. See [STORAGE.md](STORAGE.md#inventory). |
| A driver for every truck | No driver boxes on jobs, no Who drives list in Setup › Fleet and drivers, and a truck without a driver doesn't make a job need scheduling. The texts just name the truck. |
| Office approves new quotes from the crew (starts off) | On: a crew lead's new quote waits for the owner or dispatch to approve it (Today: *New quote to approve*), then the customer signs it. Off: the customer's signature is enough, and the office is told. |
| Dispatch can take payments | Dispatch has no payment buttons (*The owner takes payments on this job*); the server refuses dispatch's payments too. |
| Dispatch can give refunds (starts off) | On: dispatch can refund a card payment from a job's Payments, as the owner can (Nov 22). Off: only the owner; the server refuses dispatch's refunds too. |
| Dispatch sees revenue | No Revenue screen for dispatch; Today shows what's to schedule instead of what's owed. |
| Close out jobs (starts off) | On (Nov 30): **Close out** goes through each finished job from the last 60 days, oldest first, to check its bill, signatures, payments, crew hours and margin, then close it out; Today says how many are waiting, and a closed-out job is locked until the office reopens it. See [CLOSEOUT.md](CLOSEOUT.md). |

## Where it's kept

The switches are `settings.opt` in the company's settings (`org/settings`), next to the older ones
they sit with (`comms.alerts.*`, `payMin`, `shopTravel`, `nteCap`). A switch that was never flipped
uses its default. The server reads the same settings for texts and payments.

## The time clock and the job

Each person's clock card on Today has their name, where they stand (Clocked out, On the clock, On
break), one big **Clock In** button, or **Break** / **End break** and **Clock Out** once they're on
the clock, what they clocked in for, and the day's paid time with breaks taken out ("2h 30m paid today
(breaks not counted)"). Crews and leads have it on their **Jobs** screen, under "Good morning" and the
date: one big **Clock In** button, the paid time on one line, and while they're on the clock whether
their location is being shared. The clock card is the one place to clock in and out: there is no
separate round clock button.

With **Everyone clocks in before Start job** on, the crew lead's **Start job** waits until everyone
on the job is clocked in; the card ticks who is ("Crew: Marcus (lead) ✓, Dee, Luis") and says who it
is waiting on. When the job starts, everyone on it is logged on the job: their cards say "On the job:
Priya Nair since 8:05 AM", and phones that weren't the one starting it get a notice. Clocking out
takes a person off the job, clocking back in puts them on again, and so does the office adding or
taking them off the crew while it runs. The finish takes everyone off. The job sheet lists each
person's time on the job, and Reports › Employee hours counts it under On jobs (pay still comes
from the clock, breaks not counted).

