# Connect Jarvis to LynxOS

Jarvis is a connector that lets Claude read your LynxOS numbers (accounts, savings goals, recurring payments, net worth, portfolio, broker cash, pension, Analytics) and, only with your yes, change the everyday things: transactions, goals, recurring payments, pension updates, broker cash, accounts and categories.

Connector address: `https://expense-tracker-phi-ivory-98.vercel.app/api/mcp`

## Set it up
1. Open Claude (the app or claude.ai) → Settings → Connectors → Add custom connector.
2. Name: `LynxOS`. URL: the address above. Tap Add, then Connect.
3. A LynxOS page opens: "Connect Claude to LynxOS". Sign in with your LynxOS email and password, then tap Allow.
4. You are back in Claude. Open the LynxOS connector's tool list and set the tools like this:
   - Always allow: all the read tools (`get_overview`, `list_accounts`, `list_categories`, `list_goals`, `list_recurring`, `find_transactions`, `spending_summary`, `get_net_worth`, `get_portfolio`, `get_broker_cash`, `get_pension`, `get_goal`, `get_analytics`) and all the propose tools (`propose_add_transaction`, `propose_edit_transaction`, `propose_delete_transaction`, `propose_mark_recurring_paid`, `propose_goal_change`, `propose_recurring_change`, `propose_pension_update`, `propose_broker_cash_change`, `propose_account_change`, `propose_category_change`). They only read or draft; nothing is saved.
   - Always ask: `confirm_change` (never "Always allow"). `cancel_change` can be either.
5. Create a Project called "Jarvis". Paste the text from `project-instructions.md` (everything below the line) into its Instructions.
6. Try it in that Project: "How am I doing this month?"

## How changes work
Claude shows you what it wants to do, word for word. Say yes. Claude then asks to save, and the Claude app shows its own Allow box. Tap Allow. A proposal works once and expires after 10 minutes.

## What stays in the app
Jarvis refuses these and tells you which screen to use: deleting or archiving an account, changing an account's type (Profile → Accounts & cards → the account); deleting a goal (Savings → the goal → pencil → Delete goal); deleting a pension entry or setting up or removing the pension (Investments → Pension); settings such as budget day, default account, profile, appearance, notifications, app lock and the getquin link (Profile); Delete all data (Profile → Delete all data). Since 2026-12-16 the database itself refuses these for the connector too, so they stay app-only even if Jarvis's own checks were skipped.

## Only your Claude
Only tap Allow on the "Connect Claude to LynxOS" page right after you pressed Connect in your own Claude. Never for a link someone sent you. LynxOS only accepts the Claude connection that was set up on 2026-12-13; a key from any other app sees nothing. If you remove the connector and add it again, Claude gets a new id and Jarvis answers "This app is not allowed to use LynxOS" until Claude adds the new id (a small database change).

## Remove access
Claude → Settings → Connectors → LynxOS → Remove. Removing it in Claude may leave the old connection valid on the LynxOS side; to be sure it's dead, ask Claude (in Claude Code) to take its id off the allowed list.

## If it says to sign in again
Open the LynxOS connector in Settings → Connectors and tap Connect again. Sign in on the LynxOS page and tap Allow.
