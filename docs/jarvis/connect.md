# Connect Jarvis to LynxOS

Jarvis is a connector that lets Claude read your LynxOS numbers and, only with your yes, add, edit or delete transactions.

Connector address: `https://expense-tracker-phi-ivory-98.vercel.app/api/mcp`

## Set it up
1. Open Claude (the app or claude.ai) → Settings → Connectors → Add custom connector.
2. Name: `LynxOS`. URL: the address above. Tap Add, then Connect.
3. A LynxOS page opens: "Connect Claude to LynxOS". Sign in with your LynxOS email and password, then tap Allow.
4. You are back in Claude. Open the LynxOS connector's tool list and set `confirm_change` to ask every time (never "Always allow"). The read tools you can leave as you like.
5. Create a Project called "Jarvis". Paste the text from `project-instructions.md` (everything below the line) into its Instructions.
6. Try it in that Project: "How am I doing this month?"

## How changes work
Claude shows you what it wants to do, word for word. Say yes. Claude then asks to save, and the Claude app shows its own Allow box. Tap Allow. A proposal works once and expires after 10 minutes.

## Remove access
Claude → Settings → Connectors → LynxOS → Remove. Jarvis can no longer see or change anything.

## If it says to sign in again
Open the LynxOS connector in Settings → Connectors and tap Connect again. Sign in on the LynxOS page and tap Allow.
