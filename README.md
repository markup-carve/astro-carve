# astro-carve

[![CI](https://img.shields.io/github/actions/workflow/status/markup-carve/astro-carve/ci.yml?branch=main&label=CI)](https://github.com/markup-carve/astro-carve/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@markup-carve/astro-carve)](https://www.npmjs.com/package/@markup-carve/astro-carve)
[![License](https://img.shields.io/github/license/markup-carve/astro-carve)](LICENSE)

Astro integration for Carve 0.2 `.crv` pages and imports. Documents render during the site build. Read the [Carve 0.2 specification](https://github.com/markup-carve/carve/tree/main/spec/0.2) for the language syntax.

## Install

```sh
npm install @markup-carve/astro-carve@^0.2
```

This needs Node.js 20 or newer.

## Usage

```js
import carve from '@markup-carve/astro-carve'

export default { integrations: [carve()] }
```

## Documentation

- [Carve documentation](https://markup-carve.github.io/carve/)
- [Documentation index](docs/README.md)
