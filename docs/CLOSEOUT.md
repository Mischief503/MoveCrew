# Closing out jobs, and the bill locked once it's signed

Two things from the MoveitPro closeout screen Richie's boss uses (asked for Nov 30): the customer's signature locks
the bill, and the office closes out each finished job after checking it.

## The bill locks once it's signed

**Options › Billing out › Lock the bill once it's signed** (on to start).

- The forms the customer signs at the end of the move show **The bill**: the quote, what the bill is made of
  (billed by the clock, materials, charges and credits), the bill, and what's paid so far. "By signing, you agree to
  this bill. Once it's signed, only the office can change it."
- Each of those signatures keeps the bill it was signed at. Forms signed ahead in the customer app don't lock
  anything: they're signed before there's a bill.
- Once the job is finished and its forms are signed, or it's paid, or it's closed out, the bill is **locked**. The crew
  lead's card says who signed it and at what ("Marcus Tull signed the bill at $733, Nov 30, 9:04 PM. Charges, credits
  and materials are locked. The office can change the bill."), and has no charge or credit box, no Add materials and no
  Change for the drive back. A tap that comes in anyway (an old screen, another phone) is refused.
- The office changes a locked bill with **Change the bill** on the job sheet (or on the job's card in Field view): it
  asks **Why change the bill?** and won't unlock without a reason. The reason and who gave it go in the job's activity
  ("Bill unlocked to change it, by Dee: “Forgot the stair carry”"). While it's unlocked, Edit quote, the clock's hours
  and miles, charges, credits and materials work as usual, and the note says what the bill is now. **Done: lock it
  again** locks it, and the activity has the bill before and after ("Bill locked again: $733 → $808 (Dee)").
- Job costs (a dump fee, fuel, tolls) aren't on the customer's bill, so they lock only when the job is paid or closed
  out.
- **Off:** a signed bill isn't locked. The crew lead adds charges and credits until the job is paid, and the office
  changes a paid bill without a reason, as before.

## Close out

**Options › Office › Close out jobs** (off to start).

- **Close out** (in More, and in the side menu on a wide screen) goes through the finished jobs (Complete or Paid)
  from the last 60 days, one at a time, oldest first: "1 of 17". **Back** and **Next** move along the list.
- Each job shows:
  - the bill, and what it's made of next to the quote;
  - who signed it and at what (and if the bill changed after), or the forms not signed yet;
  - the payments, or what's still to collect, or the invoice and when it's due;
  - the crew and their hours, with the tip and how it's split;
  - the margin: the crew's hours at the crew cost in the Rate card, the materials' cost, the job costs and a per diem
    paid to the crew (the owner, and dispatch when **Dispatch sees revenue** is on);
  - an open damage claim, and the crew's notes;
  - **Ask for a review**: the company's review link (Setup › Customer app › Review page) in a text, sent from the
    office's own phone (**Text it from your phone**), or **Copy the text**. Sending it from the company line and by
    email come with the messages batch.
- **Close out job** closes it and moves to the next one. **Open the job** opens its job sheet to fix something first.
  Things still open (a balance, a form, a claim) are shown but don't stop it: a balance stays due after the job is
  closed out, and a claim stays open.
- **Today** has "Close out 5 finished jobs", with their names. A job sheet that's ready has **Close out job** as its
  next step.
- **A closed-out job is locked:** "Closed out" by its status, and at the top of the sheet who closed it out and when.
  The bill can't be unlocked, and the schedule, status and crew can't be changed. Payments for what's still owed,
  photos, notes, the customer's details and damage claims carry on. **Reopen** asks why, puts the reason in the
  activity, and the job goes back in the list.
- When nothing's waiting: "All caught up", and the last five jobs closed out.

## Where it's kept

- `j.signed[].bill`: the bill a signature at the end of the move was signed at.
- `j.billOpen` `{by, at, why, was}`: the office unlocked the bill, and the bill when it did.
- `j.closed` `{by, at}`: closed out.
- `j.review` `{by, at, how}`: asked for a review (`how`: `phone` or `copy`).

All three are saved with the job (jobDoc). The lock is the app's, as the crew lead's charge permission is; the
database doesn't check it.
