# Position page redesign (2026-11-29)

**Why:** the page for one position (Investments → Portfolio → tap a position) mixed dollars and euros
("Average buy price" in €, "Price now" labelled $ but really €, trades in $ each but € in total) and its
layout said little. Owner approved the mockup `.harness/position-final.html` (without its footer text).

**Approaches considered** (`.harness/position-mockups.html`): A · simple story (put in → worth now, six
facts, trades), B · buys on a price chart, C · navy top + tiles + timeline. Owner picked a mix: a price
chart with the buys on top, A's six tiles, C's activity timeline. A position bought in dollars shows in
dollars on this page only; the portfolio page stays in euros.

## Design
- **Top card:** logo, name, "Stock · META · since 8 May", a USD/EUR tag; value; gain since you bought
  (chip); a read-out line ("+$19,08 today · $629,10 a share", or the day/buy being touched); the price chart;
  1M · 6M · 1Y switch (1Y first); legend (You bought · Dividend · Your average). Dollar positions get an
  "In euros" row: getquin's euro value and gain.
- **Chart:** the position's daily price for a year from getquin (`getTimeSeries(isin, period: "year",
  currency)`, unofficial like the rest), ending at today's price; buys as rings on the line (size = money),
  a lane under it with a bar per buy (money added) and green dots for dividends; dashed orange average
  price; drag to read a day, touch a ring to read a buy. If the prices can't be loaded, the lane and the
  average still show with "Price history unavailable".
- **Six tiles:** Shares (from N buys), Share of portfolio (rank), You paid per share (average), Price now
  (± vs your average), Today, Dividends.
- **Activity:** timeline of the position's trades (buys, sales, rewards, dividends), year labels, first 7
  then "Show all N".
- **No footer text.**

## Money in dollars (USD positions, when a dollar rate is known)
- Average paid = Σ(units × price) ÷ Σ units over the buys, from the trades' own dollar prices.
- Price now = euro price (value ÷ units) ÷ euros per dollar (the ECB rate the app already keeps).
- Value = price × units; put in = average × units held; gain = value − put in; today from getquin's day %.
- Dividends and every activity amount = units × price in dollars, as traded.
- Without a dollar rate the page falls back to euros.
- Euro positions use getquin's euro numbers as before.

## Built
- `api/getquin.js`: `?isin=…&currency=EUR|USD` answers `{ prices: [[day, price]] }` (login required).
- `src/lib/portfolio.js` `positionView` (maths, tested in tests/portfolio.test.js);
  `src/lib/getquin.js` `fetchPrices`; `src/components/PositionChart.jsx`; `PositionPage` in Portfolio.jsx.
