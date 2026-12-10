# Contributing

Bug reports, ideas and pull requests are welcome. For security problems see [SECURITY.md](SECURITY.md).
Everyone taking part is expected to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Issues

Search the existing issues first. For a bug, include the version (shown on the _Nodes_ page), how you installed
WarrenDNS (Docker, deb/rpm, binary) and what you expected to happen. Logs help a lot: `docker logs` or
`journalctl -u warrendns`.

## Pull requests

For anything bigger than a small fix, open an issue first so we can agree on the approach before you spend time on it.

How to build, run a dev instance and run the tests is described in
[Development](https://docs.warrendns.net/docs/development). Before you push:

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

CI runs the same checks plus the end-to-end test in `tools/e2e`.

- Keep a pull request to one change. Refactoring next to a fix makes it hard to review.
- Add or update tests for what you change.
- If the change affects users, update the docs in `docs/website/content/docs` in the same pull request.
- Commit subjects end up in the release notes, so keep them short and readable. With a conventional-commit
  prefix they're sorted into sections: `fix: PTR answers for /31 networks`, `feat: ...`, `docs: ...`.
- Use npm for the frontend and the docs, and don't commit other lockfiles.

### AI tools

You can use AI tools. You are still responsible for what you submit: test your changes yourself, and make sure you
understand every line and can explain it in the review. The code has to stay maintainable by humans, so keep it as
simple and readable as code you would write by hand.

## Docs

The documentation is a [Fumadocs](https://fumadocs.dev) site (Next.js, exported as static files) in `docs/website`. Run it locally with:

```sh
cd docs/website
npm ci
npm run dev
```

- Pages are MDX files in `content/docs`. The `title` in the frontmatter is the heading of the page, an optional
  `navTitle` the shorter name in the sidebar. Link other pages by their file, like `[Clustering](./clustering.mdx)`.
- The order of the sidebar is in the `meta.json` files: `---Name---` starts a group, `...guides` puts the pages of a
  folder in its place.
- Screenshots go to `public/img` and are linked as `/img/<name>.png`.
- `content/versions/<version>` are the docs of the releases. The release workflow adds them with
  `node scripts/version.mjs <version>`; fix them only for mistakes in that release.
- `npm run build` writes the site to `build/`. `DOCS_CHANNEL=release npm run build` builds docs.warrendns.net: only the
  releases, the newest at `/docs/`.

## License

By contributing you agree that your work is released under the [MIT license](LICENSE), like the rest of the project.
