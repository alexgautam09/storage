# ARCH-style Math Problem Archive

A small, static personal archive for olympiad problems. The interface follows ARCH’s index, problem-list, and individual hint-detail flow: an index for finding/creating PUIDs, a problem page with linked blue hint cards, and a separate page for each hint.

## Publish on GitHub Pages

1. Put `index.html`, `styles.css`, `app.js`, and `README.md` in the root of your repository.
2. Open **Settings → Pages**.
3. Choose **Deploy from a branch**, then `main` and `/(root)`.
4. Save and open the published Pages URL.

No build step, server, database, or framework is required.

## Creating a problem

On the ARCH index, enter a PUID (letters and digits) and an optional source URL, then click **Create**. This creates the entry immediately and opens its page. Choose **Edit** to add the statement, source metadata, status, topics, hints, ideas, walkthrough, and solution.

Each hint appears as a blue link card showing its percentage/title and optional keywords. Click a card to open its own hint page, with separate **Rendered hint** and **Plain text hint** panels. From that page, use **Add another hint**, **Update hint**, or **Delete hint**. Add as many hints as you need; new default labels progress in 10% increments (0%, 10%, 20%, and so on). Ideas, Walkthrough, and Solution (TeX) remain separate compact reveal controls on the problem page. `Trying` is red; `Solved` is green.

## Evan-style TeX

MathJax handles the mathematics and the archive recognizes common Evan-style environments, including:

```latex
\begin{claim}[Key observation]
The statement of the claim.
\end{claim}

\begin{proof}
The proof goes here.
\end{proof}

\begin{lemma}
A useful lemma.
\end{lemma}
```

Common supported environments include theorem, lemma, proposition, corollary, claim, algorithm, example, remark, answer, conjecture, definition, exercise, fact, problem, ques, proof, soln, subproof, and solution. Numbered theorem-style environments share a counter within each rendered section; starred forms are unnumbered.

## Asymptote

Write Asymptote inside either of these forms in a hint, walkthrough, ideas section, or solution:

````text
```asy
import geometry;
size(8cm);
pair A=(0,0), B=(4,0), C=(1.5,2.8);
draw(A--B--C--cycle);
dot("A", A, SW);
dot("B", B, SE);
dot("C", C, N);
```

\begin{asy}
import geometry;
size(8cm);
draw(unitcircle);
\end{asy}
````

The site loads the `asymptote-web` 0.3.3 WebAssembly compiler from jsDelivr (with unpkg as a fallback), initializes it using the published `getAssetUrls()` / `createAsymptote()` API, and renders SVG in the browser with `render(source, { files, format: "svg" })`. The first render needs an internet connection. Use **Test Asymptote compiler** in the editor to check whether the browser can download and initialize the compiler. If the test fails, the error panel shows the runtime or compiler diagnostic rather than silently leaving a blank figure.

### Custom `.asy` imports

For imports such as `import olympiad;`, choose **Edit**, upload `olympiad.asy` under **Asymptote support files**, and save. Upload each custom module used by that problem. The files are stored in that problem's archive entry and passed to the browser compiler as virtual files; the compiler does not read files from your computer or arbitrary local paths. Imports such as `import olympiad;` expect the uploaded file to be named `olympiad.asy`.

**Limitations:** The browser build renders SVG and does not bundle TeX typesetting. Use ordinary text labels such as `dot("A", A, N);` rather than TeX-powered labels. Some native Asymptote features and external packages may not be included in the WebAssembly build. GitHub Pages also does not set cross-origin isolation headers, so the compiler uses its supported single-threaded mode.

## Storage and backups

This GitHub Pages version stores the archive in `localStorage` in the browser where you use it. GitHub Pages cannot silently write changes back into the repository. Use **Export backup** to download a JSON file and **Import** to restore or merge it on another browser/device. Keep a copy of the JSON backup somewhere safe.

The storage key is intentionally unchanged (`problem-vault-data-v1`) so records from the previous version remain available in the same browser. Existing single-text hints are normalized into individual hint entries. Existing hints are kept, and clicking a hint now opens the dedicated hint-detail view.

## Files

- `index.html` — page structure and MathJax configuration.
- `styles.css` — ARCH-inspired index, problem page, editor, hint cards, and theorem styling.
- `app.js` — local archive storage, editing, rendering, Evan-style environment parsing, and browser-side Asymptote integration.
- `README.md` — setup and usage notes.
