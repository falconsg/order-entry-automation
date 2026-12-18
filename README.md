# Order entry automation

This is order entry automation for wholesalers and distributors who sell through Shopify and still get purchase orders by email.
Claude reads the order from the PDF, the CSV file or the email itself.
The server matches it with your Shopify products and customers, and shows you the draft order next to the original.
You correct what is wrong and press Approve, and only then a Shopify **draft order** is created.

Claude can't create anything, and nothing is charged or sent to the customer.
You finish the draft in Shopify, as you would with one you typed yourself.

Made by Falcon Software Group ([falconsg.com](https://falconsg.com)).
Not affiliated with Shopify, Google or Anthropic.
All names, products and orders in this repository are made up.

## When you don't need this

Shopify itself doesn't turn an emailed order into a draft order on its own, as far as we could find in December 2026.
But look at these first:

- **A few orders a week.** Shopify's assistant, [Sidekick](https://help.shopify.com/en/manual/ai-powered-tools/sidekick/help-and-guidance), can prepare a draft order when you ask for it in the admin, and it [accepts PDF and CSV files](https://help.shopify.com/en/manual/ai-powered-tools/sidekick/set-up). It is included, and you review the draft before it is saved. It doesn't watch a mailbox, and its pages don't say how well it reads order lines from a file.
- **Customers who would order online.** With [Shopify B2B](https://help.shopify.com/en/manual/b2b), business customers order at their own prices, and nobody has to type anything.
- **You want a finished app with support.** Several apps in the Shopify App Store do nearly the same as this one, such as [POMate](https://apps.shopify.com/po-to-draft-order), [AutoApprove](https://apps.shopify.com/autoapprove) and [LevelOps](https://apps.shopify.com/levelops-email-to-order). We haven't tested them. For most stores, one of them is the quicker choice.
- **You want to ask Claude about your store.** Use the [Shopify connector for Claude](https://claude.com/connectors/shopify).

This project is for a business that wants its own rules for what to check, orders and customer data in its own accounts, or the same process connected to other systems later.

## Try it in one minute

You need no Shopify store, mailbox, keys or cloud account.
It runs the real server code on your computer, against a simulated Shopify and a simulated Claude.
It needs Node 22.19 or newer.

```bash
git clone https://github.com/falconsg/order-entry-automation.git
cd order-entry-automation
npm install
npm run demo        # six short scenes in the terminal
npm run demo:web    # the orders page, at http://localhost:8794/orders
```

Open the browser demo in Chrome or Edge.
Safari may refuse its sign-in cookie, because the demo runs without https.

![An emailed order on the left, and the proposed draft order with its problems marked on the right](docs/order.png)

## What it does and doesn't do

| It does | It doesn't |
| --- | --- |
| Read orders from PDF and CSV files and from the email's text | Read Excel or Word files, or photos. It names the files it skipped |
| Match a product only when the SKU is exactly the same | Guess. Anything else is a list of suggestions, and a person picks |
| Find the customer by the sender's email address | Pick a customer because the name looks right |
| Use each company's own prices and quantity rules, with Shopify B2B | Change prices, products, stock or customers in Shopify |
| Create a draft order, once | Complete it, charge for it, send an invoice or reserve stock |

**Before you approve, it points out:**

- a price on the order that is not your Shopify price
- not enough stock
- a quantity that is missing, unusually large, counted in cases, or against a company's minimum or steps
- a PO number that was already used, in Shopify or in another email
- a sender who could not be verified, or whose address isn't known for that customer
- sums on the order that don't add up, which is often a misread digit
- a missing address, a past delivery date, skipped files, and changes to an earlier order

Red points have to be fixed.
Yellow points have to be confirmed with a tick.

## What happens step by step

```mermaid
flowchart TD
  A[A purchase order arrives by email] --> B[gmail-webhook passes it on, signed]
  B --> C[Claude reads it and fills in a form]
  C --> D[The server compares it with Shopify]
  D --> E[You see the original next to the draft]
  E -->|correct something| D
  E -->|reject| F[Nothing is created]
  E -->|approve| G[The server compares it once more]
  G -->|something changed| E
  G -->|all the same| H[One draft order in Shopify]
  H --> I[It is read back and compared]
```

**How does the email get here?**
Through [gmail-webhook](https://github.com/falconsg/gmail-webhook), a separate small server that watches a Gmail label.
Its delivery format isn't tied to Gmail, so something else can send the orders too.

**What does Claude do?**
It copies what is on the order into a form: customer, PO number, lines, address, date and notes.
It has no other abilities here, and it never sees your Shopify data.
Matching, prices and warnings are ordinary code.

**What if Claude or Shopify is down?**
The order is tried again after 1, 5 and 30 minutes.
Then it waits on the page for a person: with an empty form next to the original if Claude couldn't read it, or with what Claude read if Shopify didn't answer.

**Whose price counts?**
Shopify's, unless you choose the price on the order for that line.

## How it avoids creating an order twice

- **The same email again.** Each email has an ID and is handled once.
- **The same order in another email.** The PO number gives it away. You decide whether it is a repeat.
- **Double clicks.** Only one request can claim an order, and only for the version that was on the screen.
- **Lost connections.** Shopify has no documented way to make a repeated request for a draft order safe. So every draft gets its own tag, such as `OE-4F2A90C1B7`. If Shopify doesn't answer, the server looks for that tag and never sends the request again. If it can't find one, the order is marked "Needs checking" and a person looks in Shopify.

## Security

- Every email must carry a valid signature from gmail-webhook, or it is refused.
- Staff sign in with Google. Only the addresses on your list get in, and the list is checked on every request.
- Text from emails and files is treated as data. If an email tries to give Claude orders, the worst it can do is fill in the form wrongly, and a person still compares it with the original.
- The only request that can change something in Shopify is the one that creates a draft order. The server can't complete, change or delete one.
- Shopify's permissions are wider than that: the one for creating draft orders also allows changing them. So keep the app's secret safe.
- The page runs no scripts, can't be shown inside another site, and checks every form.
- Who signed in, corrected, approved or rejected is recorded.
- Creating draft orders is off until you switch it on (`CREATE_ENABLED`).
- Logs contain no names, addresses, file links or order contents.

**One thing to know:** if you give an AI assistant control of a browser where staff are signed in, it could press Approve itself.
Use the page from a browser your assistant doesn't control.

## Limits

**This has only been tested against the simulated Shopify and Claude in this repository, not with a real store, a real mailbox or the real Claude.**

- The simulated Shopify runs this server's real requests against a cut-down copy of [Shopify's published schema](https://shopify.dev/docs/api/admin-graphql/2026-10), so wrong field names or types fail. Its behavior follows Shopify's documentation, linked below.
- The simulated Claude only understands the demo's own documents. The demo shows how an order moves, and not how well Claude reads.
- Emails were tested with the examples that come with gmail-webhook. Whether a sender is shown as verified has not been tested with real Gmail.
- One test runs the built server in Cloudflare's own runtime on a laptop.

Follow the test list in [SETUP.md](SETUP.md) before you rely on it.

- One store, one currency, up to 100 lines per order, and one purchase order per email. More than one is pointed out.
- Up to 10 files and 20 MB per email, with PDFs up to 10 MB and CSV files up to 512 KB each. Small pictures inside an email are taken for logos and ignored.
- It can't calculate tax or shipping. Do that in the draft order.
- Units aren't converted. "12 cases" is pointed out, and a person enters the right number.
- Prices with fractions of a cent can't be taken over from the order.
- Draft orders can't be searched by PO number, so only the newest 100 are checked for repeats, along with all orders. An older order can be missed if its PO number was written with other spaces or dashes.
- "In stock" is Shopify's total for all your locations.
- Emails, files and orders are kept in your Cloudflare account. There is no button to delete one, and nothing is removed automatically.
- Shopify [deletes draft orders](https://help.shopify.com/en/manual/fulfillment/managing-orders/create-orders/create-draft) that nobody has touched for a year.

What we couldn't confirm in Shopify's documentation:

- Whether a PO number can be set on a draft order for a customer who isn't a B2B company. Shopify's order pages describe it mostly for B2B. The server compares the saved draft and tells you if the number is missing.
- How soon a new draft order shows up in the list. That is why "not found" never counts as "not created".
- Whether Shopify itself enforces a company's quantity rules on draft orders.
- Whether a custom app made in the Dev Dashboard can read customer names and addresses on the Basic plan. See [SETUP.md](SETUP.md), step 1.

## How it's built

TypeScript on Cloudflare Workers.
A Durable Object with SQLite holds the emails, orders and activity log.

| Path | Purpose |
| --- | --- |
| `src/intake/` | Taking in signed emails; `email-intake.ts` is copied from gmail-webhook |
| `src/reading/` | Fetching the files, and what Claude is asked |
| `src/orders/check.ts` | Matching products and customers, and every warning |
| `src/orders/service.ts` | Reading, correcting and approving |
| `src/shopify/` | Every request to Shopify, all in `queries.ts` |
| `src/store/` | Storage, with the steps that must happen at once |
| `src/web/` | Sign-in and the orders page |
| `demo/` | The simulated Shopify and Claude, the walkthrough and the local page |
| `test/` | The tests |

```bash
npm run check   # types, tests, and one full run in Cloudflare's runtime
```

The documentation it was built from:

- Shopify draft orders: [draftOrderCreate](https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/draftOrderCreate) and [its input](https://shopify.dev/docs/api/admin-graphql/2026-10/input-objects/DraftOrderInput)
- Shopify access: [tokens](https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant), [permissions](https://shopify.dev/docs/api/usage/access-scopes) and [protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data)
- Shopify behavior: [versions](https://shopify.dev/docs/api/usage/versioning), [errors](https://shopify.dev/docs/api/usage/response-codes), [limits](https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits), [search](https://shopify.dev/docs/api/usage/search-syntax) and [which requests can be repeated safely](https://shopify.dev/docs/apps/build/apis/graphql-admin/implementing-idempotency)
- Claude: [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) and [PDF support](https://platform.claude.com/docs/en/build-with-claude/pdf-support)

This uses Shopify's API version 2026-10, which Shopify supports until October 2027.
Update `API_VERSION` in `src/shopify/queries.ts` before then.

## Use it with your store

[SETUP.md](SETUP.md) has the steps.
Plan an afternoon, and use a development store first if you can.

Licensed under [Apache 2.0](LICENSE).
