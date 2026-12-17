# Outliq

Know your max leverage before you open.

Outliq shows leverage limits, current risk, liquidations and distance to liquidation for Pacifica perps on Solana. It only reads public data and never asks for a key.

- Site: https://outliq.xyz
- Docs: https://outliq.xyz/docs
- Alerts in Telegram: https://t.me/outliq_bot
- X: https://x.com/outliq

`job/collect.js` runs every hour and writes limits and a week of liquidations to the `data` branch. The maths is in `src/`.

Estimates from past prices, not financial advice. Not affiliated with Pacifica or Solana.
