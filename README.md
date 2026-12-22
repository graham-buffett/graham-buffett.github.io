# Modern Graham-Buffett screener

**Live page:** https://jaydenwong15.github.io/grahams-modern-screen/

A value-investing helper for individual investors. Build a watchlist of up to 10 US-listed stocks (saved in your browser), check it against each company's SEC filings and today's price, and see why each stock is rated the way it is. The screen rates; you decide. It never suggests how much to buy.

Each stock is rated by one of two routes:

| | Graham's route | Buffett's route |
|---|---|---|
| Idea | A fair company at a wonderful price | A wonderful company at a fair price |
| Shared tests | Size, earnings stability, shareholder returns, earnings growth | The same four |
| Own tests | Financial condition, price vs earnings, price vs assets | Return on equity with little debt, owner earnings, retained-earnings test, owner-earnings yield vs the 10-year Treasury |

A stock's score is the average of its stronger route's tests, and that one number sets the rating: **Invest** at 80 or more. An emblem beside the rating shows the route it passed: Graham's book, Buffett's castle and moat, or both. Otherwise the stronger route's average decides **Watch** (60+) or **Avoid**.

## What it's built on

- **SEC EDGAR XBRL company facts:** 123.9 million reported facts reshaped into 116,230 company-years; thresholds come from 101,269 company-years (FY2010–FY2024).
- **Prices:** Finnhub (live), Twelve Data (charts), SimFin (year-end reference prices; not redistributed).
- **10-year US Treasury yield:** U.S. Treasury daily par yield curve.
- **Inflation:** US Bureau of Labor Statistics CPI-U.

Back-test (FY2014 ratings followed to FY2024, without prices): Buffett-route picks had 6.0% loss years and 0.9% failure exits; Graham-route picks had 10.6% and 1.1%.

## How it works

- `pipeline/`: batch extraction and scoring (Node). `pipeline/lib/score.mjs` holds every rule and is shared with the page.
- `index.html` + `app/`: the page. It scores a stock live in the browser from its SEC filings. Your watchlist and your own calls stay in your browser (localStorage); there is no account.
- `worker/`: a Cloudflare Worker that holds API keys and relays SEC data, prices, the Treasury yield and the AI explanations (Claude Haiku). The AI explains scores; code computes them.
- `test/`: offline tests (`node test/engine_test.mjs` and others).
- A nightly GitHub Action refreshes the stored scores from the SEC's bulk data.

## Notes

This started as a Big Data and AI in Business project at the National College of Ireland. It is a screen, not investment advice. It is an independent project inspired by the published writings of Benjamin Graham and Warren Buffett, and is not affiliated with or endorsed by Warren Buffett or Berkshire Hathaway.
