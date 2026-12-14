# Changelog

## [0.2.31](https://github.com/openfga/vscode-ext/compare/v0.2.30...v0.2.31) (2026-12-14)


### Added

* show OpenFGA types and relations in the editor outline ([#666](https://github.com/openfga/vscode-ext/issues/666)) ([d457b67](https://github.com/openfga/vscode-ext/commit/d457b67d845210cca3342afc771778666fc9c52d))

## [0.2.30](https://github.com/openfga/vscode-ext/compare/v0.2.29...v0.2.30) (2026-11-17)


### Security

* bump @openfga/sdk to 0.9.8 to resolve [GHSA-7833-hg9v-mvxg](https://github.com/openfga/js-sdk/security/advisories/GHSA-7833-hg9v-mvxg) ([#643](https://github.com/openfga/vscode-ext/issues/643), [#645](https://github.com/openfga/vscode-ext/issues/645)) ([85002b2](https://github.com/openfga/vscode-ext/commit/85002b2bb5e8a4ea9f82369526ec25f4f3660dcd), [bf869e4](https://github.com/openfga/vscode-ext/commit/bf869e4ee38ad7a9baa14b9c28fdc3e8f89c7383))

## [0.2.29](https://github.com/openfga/vscode-ext/compare/v0.2.28...v0.2.29) (2026-11-12)


### Fixed

* resize extension icon to 512x512 for VS Marketplace ([#640](https://github.com/openfga/vscode-ext/issues/640)) ([caf0ce8](https://github.com/openfga/vscode-ext/commit/caf0ce84120f26f628c8dc7918223245187d35c7))


### Miscellaneous

* release 0.2.29 ([b3d7f3e](https://github.com/openfga/vscode-ext/commit/b3d7f3edf6b744bc1f68e830c8e107eb2c925571))

## [0.2.28](https://github.com/openfga/vscode-ext/compare/v0.2.27...v0.2.28) (2026-11-12)


### Fixed

* **ci:** upgrade VS Code test runner ([#582](https://github.com/openfga/vscode-ext/issues/582)) ([ccea27d](https://github.com/openfga/vscode-ext/commit/ccea27d2e5270fd7d5a71e2cd53ba2b75c82287a))


### Documentation

* link store file documentation from README ([#606](https://github.com/openfga/vscode-ext/issues/606)) ([a423948](https://github.com/openfga/vscode-ext/commit/a423948b97d66195f74a989015d62ec8dfcb1693))

## [0.2.27](https://github.com/openfga/vscode-ext/compare/v0.2.26...v0.2.27) (2026-07-07)

### Changed

* chore(deps): bump @openfga/syntax-transformer to 0.2.2 ([#557](https://github.com/openfga/vscode-ext/pull/557))


## v0.2.26

### [0.2.26](https://github.com/openfga/vscode-ext/compare/v0.2.25...v0.2.26) (2026-03-10)

### Added
- feat: add icon for .openfga and .fga files (#468) - thanks @rawshashimi1604

Note: re-releasing because of some release bugs. 

## v0.2.26-beta.1

### [0.2.26-beta.1](https://github.com/openfga/vscode-ext/compare/v0.2.25...v0.2.26-beta.1) (2026-03-10)

#### Maintenance
- fix: verify PAT token before publishing
- chore: split publish jobs for Open VSX Registry and Visual Studio Marketplace to run independently

## v0.2.25

### [0.2.25](https://github.com/openfga/vscode-ext/compare/v0.2.24...v0.2.25) (2026-03-10)

### Added

- feat: add icon for .openfga and .fga files (#468) - thanks @rawshashimi1604

## v0.2.24

### [0.2.24](https://github.com/openfga/vscode-ext/compare/v0.2.23...v0.2.24) (2024-09-12)

- chore: re-releasing due to a bug in v0.2.23 build

## v0.2.23

### [0.2.23](https://github.com/openfga/vscode-ext/compare/v0.2.22...v0.2.23) (2024-09-06)

- fix: `tupleuserset-not-direct` is now prioritized above `no-entrypoint` error (inherited from https://github.com/openfga/language/releases/tag/pkg/js/v0.2.0-beta.20)
- fix: correct reported location of errors in some cases (inherited from https://github.com/openfga/language/releases/tag/pkg/js/v0.2.0-beta.20)
- fix: syntax for custom themes (#260)
- fix: remove excluded user field from list_users (#258)

## v0.2.22

### [0.2.22](https://github.com/openfga/vscode-ext/compare/v0.2.21...v0.2.22) (2024-05-08)

- feat: add support for list users (#232) - See [example](https://github.com/openfga/cli/blob/7f8f86973799d9be6ae443147977e36595461bc9/example/model.fga.yaml#L72-L85)
- fix: add block chomping for yaml store model field (#228)
- fix: adding @ to allowable characters in id (#217)
- chore: fix roadmap link in docs (#220) - thanks @solon

## v0.2.21

### [0.2.21](https://github.com/openfga/vscode-ext/compare/v0.2.20...v0.2.21) (2024-04-04)

- feat: command to transform Modular Models to JSON
- fix: user & object formatter to allow '|' in ids

## v0.2.20

### [0.2.20](https://github.com/openfga/vscode-ext/compare/v0.2.19...v0.2.20) (2024-03-28)

- feat: initial beta support for [Modular Models](https://github.com/openfga/rfcs/blob/main/20231212-modular-models.md)

## v0.2.19

### [0.2.19](https://github.com/openfga/vscode-ext/compare/v0.2.18...v0.2.19) (2024-02-27)

- fix: user & object formatter to allow '/' in ids

## v0.2.18

### [0.2.18](https://github.com/openfga/vscode-ext/compare/v0.2.17...v0.2.18) (2024-02-09)

- feat: Validate `model_file` & import from external `tuple_file` fields

## v0.2.17

### [0.2.17](https://github.com/openfga/vscode-ext/compare/v0.2.16...v0.2.17) (2024-01-24)

- fix: `list` and `map` are now allowed as relation names

## v0.2.16

### [0.2.16](https://github.com/openfga/vscode-ext/compare/v0.2.15...v0.2.16) (2024-01-09)

- fix: "with" syntax not highlighting correctly
- fix: direct assignment not correctly highlighting when surrounded by brackets
- fix: Improper highlighting of comments at the end of a line

## v0.2.15

### [0.2.15](https://github.com/openfga/vscode-ext/compare/v0.2.14...v0.2.15) (2024-01-08)

- feat: warnings now issued for check objects that dont match declared tuples

## v0.2.14

### [0.2.14](https://github.com/openfga/vscode-ext/compare/v0.2.13...v0.2.14) (2024-01-05)

- feat: added validation for test tuples declared in the fga yaml
- feat: validation for check tests and list_objects fields
- feat: warnings now issued for check test and list_object user fields that dont match declared tuples

## v0.2.13

### [0.2.13](https://github.com/openfga/vscode-ext/compare/v0.2.12...v0.2.13) (2023-12-21)

- feat: validate tuples in the fga yaml document match the model
- fix: model validates in yaml when there are structural errors

## v0.2.12

### [0.2.12](https://github.com/openfga/vscode-ext/compare/v0.2.11...v0.2.12) (2023-12-13)

- fix: error when validating some valid models (error details: https://github.com/openfga/language/issues/120)

## v0.2.11

### [0.2.11](https://github.com/openfga/vscode-ext/compare/v0.2.10...v0.2.11) (2023-12-11)

- feat: Initial limited support for mixing operators

## v0.2.10

### [0.2.10](https://github.com/openfga/vscode-ext/compare/v0.2.9...v0.2.10) (2023-11-03)

- fix: syntax highlighting for conditions in yaml

## v0.2.9

### [0.2.9](https://github.com/openfga/vscode-ext/compare/v0.2.8...v0.2.9) (2023-11-03)

- feat: improved conditions support in the dsl
- fix: fix the store yaml schema causing improper validations

## v0.2.8

### [0.2.8](https://github.com/openfga/vscode-ext/compare/v0.2.7...v0.2.8) (2023-11-02)

- fix: addressed issues with enforced fields in yaml
- fix: disabled unimplemented completion

## v0.2.7

### [0.2.7](https://github.com/openfga/vscode-ext/compare/v0.2.6...v0.2.7) (2023-11-01)

- feat: validation for `.fga.yaml` files
- fix: Remove diagnostics when closing an associated file

## v0.2.6

### [0.2.6](https://github.com/openfga/vscode-ext/compare/v0.2.5...v0.2.6) (2023-10-23)

- feat: syntax highlighting for conditions

## v0.2.5

### [0.2.5](https://github.com/openfga/vscode-ext/compare/v0.2.4...v0.2.5) (2023-10-16)

- feat: syntax support for OpenFGA models embedded in YAML for testing
- feat: validation of OpenFGA models embedded in YAML for testing

## v0.2.4

### [0.2.4](https://github.com/openfga/vscode-ext/compare/v0.2.3...v0.2.4) (2023-10-10)

- feat: Hover descriptions for model keywords
- feat: Code actions for quickfixing some common errors

## v0.2.3

### [0.2.3](https://github.com/openfga/vscode-ext/compare/v0.2.2...v0.2.3) (2023-9-29)

- fix: correct document selector to enable language server for saved models on github.dev
- chore(docs): updated README and DEVELOPMENT documentation

## v0.2.2

### [0.2.2](https://github.com/openfga/vscode-ext/compare/v0.2.1...v0.2.2) (2023-9-28)

- chore: add setting to enable debug logs

## v0.2.1

### [0.2.1](https://github.com/openfga/vscode-ext/compare/v0.2.0...v0.2.1) (2023-9-27)

- feat: enable compatibility with [VS Code for Web](https://vscode.dev)

## v0.2.0

### [0.2.0](https://github.com/openfga/vscode-ext/compare/v0.1.0...v0.2.0) (2023-09-21)

- feat: Diagnostics for OpenFGA files

## v0.1.0

### [0.1.0](https://github.com/openfga/vscode-ext/releases/tag/v0.1.0) (2023-08-02)

Initial Release

- feat: Syntax highlighting for OpenFGA files
- feat: Custom OpenFGA dark theme
- feat: command to transform OpenFGA DSL to JSON
