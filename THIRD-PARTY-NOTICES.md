# Third-party notices

This portal is built on open-source packages. This file lists the **production** dependencies resolved from `pnpm-lock.yaml`, with the license each package declares. It is an inventory, not legal advice. The authoritative license text for each package is the one shipped inside that package. The project's own code is under the [MIT License](LICENSE).

Brand and icon assets are covered separately in [docs/ASSETS-AND-TRADEMARKS.md](docs/ASSETS-AND-TRADEMARKS.md): the repository ships no third-party brand or icon files, and `public/` holds one original icon.

## Regenerate

```powershell
pnpm licenses list --prod --json | node scripts/generate-third-party-notices.mjs > THIRD-PARTY-NOTICES.md
```

Run it after any change to production dependencies. The output has no dates or local paths. Platform-specific optional packages (for example the `@img/sharp-*` binaries) appear only for the operating system that generated the list.

Not covered: development-only dependencies, and the separate dependency set of the optional Managed Apps worker build (`tools/managed-apps/build/package-lock.json`).

## Summary

583 production packages.

| License (as declared) | Packages |
| --- | ---: |
| MIT | 413 |
| Apache-2.0 | 60 |
| ISC | 60 |
| BSD-3-Clause | 23 |
| BSD-2-Clause | 6 |
| Unknown | 3 |
| BlueOak-1.0.0 | 2 |
| MIT-0 | 2 |
| MIT/X11 | 2 |
| Unlicense | 2 |
| (MIT AND Zlib) | 1 |
| (MIT OR GPL-3.0-or-later) | 1 |
| (MPL-2.0 OR Apache-2.0) | 1 |
| 0BSD | 1 |
| Apache-2.0 AND LGPL-3.0-or-later | 1 |
| BSD | 1 |
| CC-BY-4.0 | 1 |
| CC0-1.0 | 1 |
| MIT AND ISC | 1 |
| Standard 'no charge' license: https://gsap.com/standard-license. | 1 |

## Packages that need a note

These declare no license, an unusual one, or a choice between licenses.

| Package | Version | License | Note |
| --- | --- | --- | --- |
| @img/sharp-win32-x64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | Optional, platform-specific image-processing binary. It bundles libvips under LGPL-3.0-or-later; the set of platform packages present differs by operating system and CPU. |
| buffers | 0.1.1 | Not verified | The package declares no license and its README has no license section. The upstream repository link (github.com/substack/node-buffers) no longer resolves, so the license could not be confirmed. Pulled in by exceljs > unzipper > binary. |
| caniuse-lite | 1.0.30001810 | CC-BY-4.0 | Browser support data, not code. Attribution: Alexis Deveria and contributors, via the Can I use database. |
| dompurify | 3.4.17 | MPL-2.0 OR Apache-2.0 (dual licensed) | Used here under the Apache-2.0 option. |
| duck | 0.1.12 | BSD-2-Clause (per upstream) | The registry metadata says "BSD"; the upstream repository (github.com/mwilliamson/duck.js) declares BSD-2-Clause in package.json and ships the 2-clause text. Pulled in by mammoth > lop. |
| gsap | 3.14.2 | GSAP Standard 'no charge' license (not an OSI license) | Terms: https://gsap.com/standard-license. Review them before redistributing a build that includes this package. |
| jszip | 3.10.1 | MIT OR GPL-3.0-or-later (dual licensed) | Used here under the MIT option. |
| khroma | 2.1.0 | MIT (per upstream license file) | package.json declares no license; the upstream repository (github.com/fabiospampinato/khroma) ships an MIT license file. Pulled in by mermaid. |
| pako | 1.0.11, 2.1.0 | MIT AND Zlib | Two versions are installed. |
| semaphore | 1.1.0 | MIT (per upstream README and bower.json) | package.json declares no license; the upstream README (github.com/abrkn/semaphore.js) states MIT and bower.json says "license": "MIT". Pulled in by @azure/cosmos. |

## All production packages

| Package | Version | License | Homepage |
| --- | --- | --- | --- |
| @antfu/install-pkg | 1.1.0 | MIT | https://github.com/antfu/install-pkg#readme |
| @asamuzakjp/css-color | 5.1.11 | MIT | https://github.com/asamuzaK/cssColor#readme |
| @asamuzakjp/dom-selector | 7.1.1 | MIT | https://github.com/asamuzaK/domSelector#readme |
| @asamuzakjp/generational-cache | 1.0.1 | MIT | https://github.com/asamuzaK/generationalCache |
| @asamuzakjp/nwsapi | 2.3.9 | MIT | http://javascript.nwbox.com/nwsapi/ |
| @auth/core | 0.41.3 | ISC | https://authjs.dev |
| @azure-rest/core-client | 2.6.0 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-client-rest/ |
| @azure/abort-controller | 2.1.2 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/core/abort-controller/README.md |
| @azure/arm-resources | 7.0.0 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/resources/arm-resources |
| @azure/arm-resourcesdeployments | 1.0.0-alpha.20250716.1 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/resources/arm-resourcesdeployments |
| @azure/core-auth | 1.10.1 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-auth/README.md |
| @azure/core-client | 1.10.1 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-client/ |
| @azure/core-lro | 2.7.2 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-lro/README.md |
| @azure/core-paging | 1.6.2 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/core/core-paging/README.md |
| @azure/core-rest-pipeline | 1.22.2 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-rest-pipeline/ |
| @azure/core-tracing | 1.3.1 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-tracing/README.md |
| @azure/core-util | 1.13.1 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/core-util/ |
| @azure/cosmos | 4.9.0 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/cosmosdb/cosmos/README.md |
| @azure/identity | 4.13.1 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/identity/identity/README.md |
| @azure/keyvault-common | 2.1.0 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/keyvault/keyvault-common/README.md |
| @azure/keyvault-keys | 4.10.2 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/keyvault/keyvault-keys/README.md |
| @azure/logger | 1.3.0 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/core/logger/README.md |
| @azure/monitor-opentelemetry | 1.18.2 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/monitor/monitor-opentelemetry/README.md |
| @azure/monitor-opentelemetry-exporter | 1.0.0-beta.43 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/monitor/monitor-opentelemetry-exporter/README.md |
| @azure/msal-browser | 4.28.1, 5.11.0 | MIT | https://github.com/AzureAD/microsoft-authentication-library-for-js#readme |
| @azure/msal-common | 15.14.1, 16.10.0, 16.13.0, 16.14.2, 16.6.2 | MIT | https://github.com/AzureAD/microsoft-authentication-library-for-js#readme |
| @azure/msal-node | 5.6.0, 7.1.0 | MIT | https://github.com/AzureAD/microsoft-authentication-library-for-js#readme |
| @azure/opentelemetry-instrumentation-azure-sdk | 1.1.0-beta.1 | MIT | https://github.com/Azure/azure-sdk-for-js/tree/main/sdk/instrumentation/opentelemetry-instrumentation-azure-sdk/README.md |
| @babel/code-frame | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-code-frame |
| @babel/compat-data | 7.29.7 | MIT | https://github.com/babel/babel#readme |
| @babel/core | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-core |
| @babel/generator | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-generator |
| @babel/helper-compilation-targets | 7.29.7 | MIT | https://github.com/babel/babel#readme |
| @babel/helper-globals | 7.29.7 | MIT | https://github.com/babel/babel#readme |
| @babel/helper-module-imports | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-helper-module-imports |
| @babel/helper-module-transforms | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-helper-module-transforms |
| @babel/helper-string-parser | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-helper-string-parser |
| @babel/helper-validator-identifier | 7.29.7 | MIT | https://github.com/babel/babel#readme |
| @babel/helper-validator-option | 7.29.7 | MIT | https://github.com/babel/babel#readme |
| @babel/helpers | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-helpers |
| @babel/parser | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-parser |
| @babel/runtime | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-runtime |
| @babel/template | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-template |
| @babel/traverse | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-traverse |
| @babel/types | 7.29.7 | MIT | https://babel.dev/docs/en/next/babel-types |
| @braintree/sanitize-url | 7.1.2 | MIT | https://github.com/braintree/sanitize-url#readme |
| @bramus/specificity | 2.4.2 | MIT | https://github.com/bramus/specificity#readme |
| @chevrotain/types | 11.1.2 | Apache-2.0 | https://chevrotain.io/documentation/ |
| @colors/colors | 1.6.0 | MIT | https://github.com/DABH/colors.js |
| @csstools/color-helpers | 6.0.2 | MIT-0 | https://github.com/csstools/postcss-plugins/tree/main/packages/color-helpers#readme |
| @csstools/css-calc | 3.2.0 | MIT | https://github.com/csstools/postcss-plugins/tree/main/packages/css-calc#readme |
| @csstools/css-color-parser | 4.1.0 | MIT | https://github.com/csstools/postcss-plugins/tree/main/packages/css-color-parser#readme |
| @csstools/css-parser-algorithms | 4.0.0 | MIT | https://github.com/csstools/postcss-plugins/tree/main/packages/css-parser-algorithms#readme |
| @csstools/css-syntax-patches-for-csstree | 1.1.3 | MIT-0 | https://github.com/csstools/postcss-plugins/tree/main/packages/css-syntax-patches-for-csstree#readme |
| @csstools/css-tokenizer | 4.0.0 | MIT | https://github.com/csstools/postcss-plugins/tree/main/packages/css-tokenizer#readme |
| @exodus/bytes | 1.15.0 | MIT | https://github.com/ExodusOSS/bytes |
| @fast-csv/format | 4.3.5 | MIT | http://c2fo.github.com/fast-csv/packages/format |
| @fast-csv/parse | 4.3.6 | MIT | http://c2fo.github.com/fast-csv/packages/parse |
| @grpc/grpc-js | 1.14.5 | Apache-2.0 | https://grpc.io/ |
| @grpc/proto-loader | 0.8.1 | Apache-2.0 | https://grpc.io/ |
| @heroicons/react | 2.2.0 | MIT | https://github.com/tailwindlabs/heroicons#readme |
| @iconify/types | 2.0.0 | MIT | https://github.com/iconify/iconify |
| @iconify/utils | 3.1.0 | MIT | https://iconify.design/docs/libraries/utils/ |
| @img/colour | 1.1.0 | MIT | https://github.com/lovell/colour#readme |
| @img/sharp-win32-x64 | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later | https://sharp.pixelplumbing.com |
| @jridgewell/gen-mapping | 0.3.13 | MIT | https://github.com/jridgewell/sourcemaps/tree/main/packages/gen-mapping |
| @jridgewell/remapping | 2.3.5 | MIT | https://github.com/jridgewell/sourcemaps/tree/main/packages/remapping |
| @jridgewell/resolve-uri | 3.1.2 | MIT | https://github.com/jridgewell/resolve-uri#readme |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | https://github.com/jridgewell/sourcemaps/tree/main/packages/sourcemap-codec |
| @jridgewell/trace-mapping | 0.3.31 | MIT | https://github.com/jridgewell/sourcemaps/tree/main/packages/trace-mapping |
| @js-joda/core | 6.1.0 | BSD-3-Clause | https://js-joda.github.io/js-joda |
| @js-sdsl/ordered-map | 4.4.2 | MIT | https://js-sdsl.org |
| @mermaid-js/parser | 1.2.0 | MIT | https://github.com/mermaid-js/mermaid/tree/develop/packages/mermaid/parser/#readme |
| @microsoft/applicationinsights-analytics-js | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-cfgsync-js | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-channel-js | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-common | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-core-js | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-dependencies-js | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-properties-js | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-react-js | 19.3.8 | MIT | https://github.com/microsoft/applicationinsights-react-js#readme |
| @microsoft/applicationinsights-shims | 3.0.1 | MIT | https://github.com/microsoft/ApplicationInsights-JS/tree/main/tools/shims |
| @microsoft/applicationinsights-web | 3.3.11 | MIT | https://github.com/microsoft/ApplicationInsights-JS#readme |
| @microsoft/applicationinsights-web-snippet | 1.2.3 | MIT | https://github.com/microsoft/ApplicationInsights-JS/tree/main#readme |
| @microsoft/dynamicproto-js | 2.0.3 | MIT | https://github.com/microsoft/DynamicProto-JS#readme |
| @microsoft/microsoft-graph-client | 3.0.7 | MIT | https://github.com/microsoftgraph/msgraph-sdk-javascript#readme |
| @napi-rs/canvas | 0.1.88 | MIT | https://github.com/Brooooooklyn/canvas#readme |
| @napi-rs/canvas-win32-x64-msvc | 0.1.88 | MIT | https://github.com/Brooooooklyn/canvas#readme |
| @nevware21/ts-async | 0.5.5 | MIT | https://github.com/nevware21/ts-async |
| @nevware21/ts-utils | 0.14.0 | MIT | https://github.com/nevware21/ts-utils |
| @next/env | 16.4.1 | MIT | https://github.com/vercel/next.js#readme |
| @next/swc-win32-x64-msvc | 16.4.1 | MIT | https://github.com/vercel/next.js#readme |
| @nodable/entities | 2.1.0 | MIT | https://github.com/nodable/val-parsers#readme |
| @opentelemetry/api | 1.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/api |
| @opentelemetry/api-logs | 0.211.0, 0.217.0, 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/api-logs |
| @opentelemetry/configuration | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/configuration |
| @opentelemetry/context-async-hooks | 2.8.0, 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-context-async-hooks |
| @opentelemetry/core | 2.8.0, 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-core |
| @opentelemetry/exporter-logs-otlp-grpc | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-logs-otlp-grpc |
| @opentelemetry/exporter-logs-otlp-http | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-logs-otlp-http |
| @opentelemetry/exporter-logs-otlp-proto | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-logs-otlp-proto |
| @opentelemetry/exporter-metrics-otlp-grpc | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-exporter-metrics-otlp-grpc |
| @opentelemetry/exporter-metrics-otlp-http | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-exporter-metrics-otlp-http |
| @opentelemetry/exporter-metrics-otlp-proto | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-exporter-metrics-otlp-proto |
| @opentelemetry/exporter-prometheus | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-exporter-prometheus |
| @opentelemetry/exporter-trace-otlp-grpc | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-trace-otlp-grpc |
| @opentelemetry/exporter-trace-otlp-http | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-trace-otlp-http |
| @opentelemetry/exporter-trace-otlp-proto | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-trace-otlp-proto |
| @opentelemetry/exporter-zipkin | 2.8.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-exporter-zipkin |
| @opentelemetry/instrumentation | 0.211.0, 0.217.0, 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-instrumentation |
| @opentelemetry/instrumentation-bunyan | 0.62.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/instrumentation-bunyan#readme |
| @opentelemetry/instrumentation-http | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-instrumentation-http |
| @opentelemetry/instrumentation-mongodb | 0.70.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/instrumentation-mongodb#readme |
| @opentelemetry/instrumentation-mysql | 0.63.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/instrumentation-mysql#readme |
| @opentelemetry/instrumentation-pg | 0.69.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/instrumentation-pg#readme |
| @opentelemetry/instrumentation-redis | 0.65.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/instrumentation-redis#readme |
| @opentelemetry/instrumentation-winston | 0.61.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/instrumentation-winston#readme |
| @opentelemetry/otlp-exporter-base | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/otlp-exporter-base |
| @opentelemetry/otlp-grpc-exporter-base | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/otlp-grpc-exporter-base |
| @opentelemetry/otlp-transformer | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/otlp-transformer |
| @opentelemetry/propagator-b3 | 2.8.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-propagator-b3 |
| @opentelemetry/propagator-jaeger | 2.8.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-propagator-jaeger |
| @opentelemetry/redis-common | 0.38.3 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/redis-common#readme |
| @opentelemetry/resource-detector-azure | 0.25.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/resource-detector-azure#readme |
| @opentelemetry/resources | 2.8.0, 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-resources |
| @opentelemetry/sdk-logs | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/sdk-logs |
| @opentelemetry/sdk-metrics | 2.8.0, 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/sdk-metrics |
| @opentelemetry/sdk-node | 0.219.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-sdk-node |
| @opentelemetry/sdk-trace | 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/sdk-trace |
| @opentelemetry/sdk-trace-base | 2.8.0, 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-sdk-trace-base |
| @opentelemetry/sdk-trace-node | 2.8.0, 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-sdk-trace-node |
| @opentelemetry/sdk-trace-web | 2.9.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-sdk-trace-web |
| @opentelemetry/semantic-conventions | 1.41.1 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js/tree/main/semantic-conventions |
| @opentelemetry/sql-common | 0.41.2 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/sql-common#readme |
| @opentelemetry/winston-transport | 0.27.0 | Apache-2.0 | https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/winston-transport#readme |
| @panva/hkdf | 1.2.1 | MIT | https://github.com/panva/hkdf |
| @playwright/test | 1.60.0 | Apache-2.0 | https://playwright.dev |
| @protobufjs/aspromise | 1.1.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/base64 | 1.1.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/codegen | 2.0.5 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/eventemitter | 1.1.1 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/fetch | 1.1.1 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/float | 1.0.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/path | 1.1.2 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/pool | 1.1.0 | BSD-3-Clause | https://github.com/dcodeIO/protobuf.js#readme |
| @protobufjs/utf8 | 1.1.2 | BSD-3-Clause | https://github.com/protobufjs/protobuf.js#readme |
| @radix-ui/primitive | 1.1.3 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-alert-dialog | 1.1.15 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-compose-refs | 1.1.2 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-context | 1.1.2, 1.1.3 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-dialog | 1.1.15 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-dismissable-layer | 1.1.11 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-focus-guards | 1.1.3 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-focus-scope | 1.1.7 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-id | 1.1.1 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-portal | 1.1.9 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-presence | 1.1.5 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-primitive | 2.1.3, 2.1.4 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-progress | 1.1.8 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-slot | 1.2.3, 1.2.4 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-use-callback-ref | 1.1.1 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-use-controllable-state | 1.2.2 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-use-effect-event | 0.0.2 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-use-escape-keydown | 1.1.1 | MIT | https://radix-ui.com/primitives |
| @radix-ui/react-use-layout-effect | 1.1.1 | MIT | https://radix-ui.com/primitives |
| @redis/client | 6.0.1 | MIT | https://github.com/redis/node-redis/tree/master/packages/client |
| @redis/entraid | 6.0.1 | MIT | https://github.com/redis/node-redis/tree/master/packages/entraid |
| @reduxjs/toolkit | 2.11.2 | MIT | https://redux-toolkit.js.org |
| @standard-schema/spec | 1.1.0 | MIT | https://standardschema.dev |
| @standard-schema/utils | 0.3.0 | MIT | https://github.com/standard-schema/standard-schema#readme |
| @swc/helpers | 0.5.23 | Apache-2.0 | https://swc.rs |
| @tediousjs/connection-string | 1.1.0 | MIT | https://github.com/tediousjs/connection-string#readme |
| @types/bunyan | 1.8.11 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/bunyan |
| @types/d3 | 7.4.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3 |
| @types/d3-array | 3.2.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-array |
| @types/d3-axis | 3.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-axis |
| @types/d3-brush | 3.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-brush |
| @types/d3-chord | 3.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-chord |
| @types/d3-color | 3.1.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-color |
| @types/d3-contour | 3.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-contour |
| @types/d3-delaunay | 6.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-delaunay |
| @types/d3-dispatch | 3.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-dispatch |
| @types/d3-drag | 3.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-drag |
| @types/d3-dsv | 3.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-dsv |
| @types/d3-ease | 3.0.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-ease |
| @types/d3-fetch | 3.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-fetch |
| @types/d3-force | 3.0.10 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-force |
| @types/d3-format | 3.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-format |
| @types/d3-geo | 3.1.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-geo |
| @types/d3-hierarchy | 3.1.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-hierarchy |
| @types/d3-interpolate | 3.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-interpolate |
| @types/d3-path | 3.1.1 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-path |
| @types/d3-polygon | 3.0.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-polygon |
| @types/d3-quadtree | 3.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-quadtree |
| @types/d3-random | 3.0.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-random |
| @types/d3-scale | 4.0.9 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-scale |
| @types/d3-scale-chromatic | 3.1.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-scale-chromatic |
| @types/d3-selection | 3.0.11 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-selection |
| @types/d3-shape | 3.1.8 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-shape |
| @types/d3-time | 3.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-time |
| @types/d3-time-format | 4.0.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-time-format |
| @types/d3-timer | 3.0.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-timer |
| @types/d3-transition | 3.0.9 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-transition |
| @types/d3-zoom | 3.0.8 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-zoom |
| @types/geojson | 7946.0.16 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/geojson |
| @types/mysql | 2.15.27 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/mysql |
| @types/node | 14.18.63, 20.19.30, 22.19.7, 24.10.9, 26.1.1 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node |
| @types/pako | 2.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pako |
| @types/pg | 8.15.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pg |
| @types/pg-pool | 2.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pg-pool |
| @types/raf | 3.4.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/raf |
| @types/react | 19.2.9 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react |
| @types/react-dom | 19.2.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-dom |
| @types/readable-stream | 4.0.24 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/readable-stream |
| @types/triple-beam | 1.3.5 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/triple-beam |
| @types/trusted-types | 2.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/trusted-types |
| @types/use-sync-external-store | 0.0.6 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/use-sync-external-store |
| @typespec/ts-http-runtime | 0.3.2 | MIT | https://github.com/Azure/azure-sdk-for-js/blob/main/sdk/core/ts-http-runtime/ |
| @upsetjs/venn.js | 2.0.0 | MIT | https://github.com/upsetjs/venn.js |
| @xmldom/xmldom | 0.8.15 | MIT | https://github.com/xmldom/xmldom |
| @xyflow/react | 12.12.0 | MIT | https://reactflow.dev |
| @xyflow/system | 0.0.83 | MIT | https://github.com/xyflow/xyflow#readme |
| abort-controller | 3.0.0 | MIT | https://github.com/mysticatea/abort-controller#readme |
| acorn | 8.15.0 | MIT | https://github.com/acornjs/acorn |
| acorn-import-attributes | 1.9.5 | MIT | https://github.com/xtuc/acorn-import-attributes#readme |
| adm-zip | 0.6.1 | MIT | https://github.com/cthackers/adm-zip |
| agent-base | 7.1.4 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| ansi-regex | 5.0.1 | MIT | https://github.com/chalk/ansi-regex#readme |
| ansi-styles | 4.3.0 | MIT | https://github.com/chalk/ansi-styles#readme |
| archiver | 5.3.2 | MIT | https://github.com/archiverjs/node-archiver |
| archiver-utils | 2.1.0, 3.0.4 | MIT | https://github.com/archiverjs/archiver-utils#readme |
| argparse | 1.0.10 | MIT | https://github.com/nodeca/argparse#readme |
| aria-hidden | 1.2.6 | MIT | https://github.com/theKashey/aria-hidden#readme |
| async | 3.2.6 | MIT | https://caolan.github.io/async/ |
| balanced-match | 1.0.2 | MIT | https://github.com/juliangruber/balanced-match |
| base64-arraybuffer | 1.0.2 | MIT | https://github.com/niklasvh/base64-arraybuffer |
| base64-js | 1.5.1 | MIT | https://github.com/beatgammit/base64-js |
| baseline-browser-mapping | 2.11.19 | Apache-2.0 | https://github.com/web-platform-dx/baseline-browser-mapping#readme |
| bidi-js | 1.0.3 | MIT | https://github.com/lojjic/bidi-js#readme |
| big-integer | 1.6.52 | Unlicense | https://github.com/peterolson/BigInteger.js#readme |
| binary | 0.3.0 | MIT | https://github.com/substack/node-binary#readme |
| bl | 4.1.0, 6.1.6 | MIT | https://github.com/rvagg/bl |
| bluebird | 3.4.7 | MIT | https://github.com/petkaantonov/bluebird |
| brace-expansion | 1.1.20, 2.1.6 | MIT | https://github.com/juliangruber/brace-expansion |
| browserslist | 4.28.8 | MIT | https://github.com/browserslist/browserslist#readme |
| buffer | 5.7.1, 6.0.3 | MIT | https://github.com/feross/buffer |
| buffer-crc32 | 0.2.13 | MIT | https://github.com/brianloveswords/buffer-crc32 |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause | https://github.com/goinstant/buffer-equal-constant-time#readme |
| buffer-indexof-polyfill | 1.0.2 | MIT | https://github.com/sarosia/buffer-indexof-polyfill#readme |
| buffers | 0.1.1 | Unknown | https://github.com/substack/node-buffers#readme |
| bundle-name | 4.1.0 | MIT | https://github.com/sindresorhus/bundle-name#readme |
| caniuse-lite | 1.0.30001810 | CC-BY-4.0 | https://github.com/browserslist/caniuse-lite#readme |
| canvg | 3.0.11 | MIT | https://github.com/canvg/canvg#readme |
| chainsaw | 0.1.0 | MIT/X11 | https://github.com/substack/node-chainsaw#readme |
| cjs-module-lexer | 1.4.3, 2.3.0 | MIT | https://github.com/nodejs/cjs-module-lexer#readme |
| classcat | 5.0.5 | MIT | https://github.com/jorgebucaran/classcat#readme |
| client-only | 0.0.1 | MIT | https://reactjs.org/ |
| cliui | 8.0.1 | ISC | https://github.com/yargs/cliui#readme |
| clsx | 2.1.1 | MIT | https://github.com/lukeed/clsx#readme |
| cluster-key-slot | 1.1.2 | Apache-2.0 | https://github.com/Salakar/cluster-key-slot#readme |
| color-convert | 2.0.1 | MIT | https://github.com/Qix-/color-convert#readme |
| color-name | 1.1.4 | MIT | https://github.com/colorjs/color-name |
| commander | 11.1.0, 7.2.0, 8.3.0 | MIT | https://github.com/tj/commander.js#readme |
| compress-commons | 4.1.2 | MIT | https://github.com/archiverjs/node-compress-commons |
| concat-map | 0.0.1 | MIT | https://github.com/substack/node-concat-map#readme |
| confbox | 0.1.8 | MIT | https://github.com/unjs/confbox#readme |
| convert-source-map | 2.0.0 | MIT | https://github.com/thlorenz/convert-source-map |
| core-js | 3.37.0 | MIT | https://github.com/zloirock/core-js#readme |
| core-util-is | 1.0.3 | MIT | https://github.com/isaacs/core-util-is#readme |
| cose-base | 1.0.3, 2.2.0 | MIT | https://github.com/iVis-at-Bilkent/cose-base#readme |
| crc-32 | 1.2.2 | Apache-2.0 | https://sheetjs.com/ |
| crc32-stream | 4.0.3 | MIT | https://github.com/archiverjs/node-crc32-stream |
| css-line-break | 2.1.0 | MIT | https://github.com/niklasvh/css-line-break#readme |
| css-tree | 3.2.1 | MIT | https://github.com/csstree/csstree#readme |
| csstype | 3.2.3 | MIT | https://github.com/frenic/csstype#readme |
| cytoscape | 3.34.0 | MIT | http://js.cytoscape.org |
| cytoscape-cose-bilkent | 4.1.0 | MIT | https://github.com/cytoscape/cytoscape.js-cose-bilkent |
| cytoscape-fcose | 2.2.0 | MIT | https://github.com/iVis-at-Bilkent/cytoscape.js-fcose |
| d3 | 7.9.0 | ISC | https://d3js.org |
| d3-array | 3.2.4 | ISC | https://d3js.org/d3-array/ |
| d3-array | 2.12.1 | BSD-3-Clause | https://d3js.org/d3-array/ |
| d3-axis | 3.0.0 | ISC | https://d3js.org/d3-axis/ |
| d3-brush | 3.0.0 | ISC | https://d3js.org/d3-brush/ |
| d3-chord | 3.0.1 | ISC | https://d3js.org/d3-chord/ |
| d3-color | 3.1.0 | ISC | https://d3js.org/d3-color/ |
| d3-contour | 4.0.2 | ISC | https://d3js.org/d3-contour/ |
| d3-delaunay | 6.0.4 | ISC | https://github.com/d3/d3-delaunay |
| d3-dispatch | 3.0.1 | ISC | https://d3js.org/d3-dispatch/ |
| d3-drag | 3.0.0 | ISC | https://d3js.org/d3-drag/ |
| d3-dsv | 3.0.1 | ISC | https://d3js.org/d3-dsv/ |
| d3-ease | 3.0.1 | BSD-3-Clause | https://d3js.org/d3-ease/ |
| d3-fetch | 3.0.1 | ISC | https://d3js.org/d3-fetch/ |
| d3-force | 3.0.0 | ISC | https://d3js.org/d3-force/ |
| d3-format | 3.1.2 | ISC | https://d3js.org/d3-format/ |
| d3-geo | 3.1.1 | ISC | https://d3js.org/d3-geo/ |
| d3-hierarchy | 3.1.2 | ISC | https://d3js.org/d3-hierarchy/ |
| d3-interpolate | 3.0.1 | ISC | https://d3js.org/d3-interpolate/ |
| d3-path | 3.1.0 | ISC | https://d3js.org/d3-path/ |
| d3-path | 1.0.9 | BSD-3-Clause | https://d3js.org/d3-path/ |
| d3-polygon | 3.0.1 | ISC | https://d3js.org/d3-polygon/ |
| d3-quadtree | 3.0.1 | ISC | https://d3js.org/d3-quadtree/ |
| d3-random | 3.0.1 | ISC | https://d3js.org/d3-random/ |
| d3-sankey | 0.12.3 | BSD-3-Clause | https://github.com/d3/d3-sankey |
| d3-scale | 4.0.2 | ISC | https://d3js.org/d3-scale/ |
| d3-scale-chromatic | 3.1.0 | ISC | https://d3js.org/d3-scale-chromatic/ |
| d3-selection | 3.0.0 | ISC | https://d3js.org/d3-selection/ |
| d3-shape | 3.2.0 | ISC | https://d3js.org/d3-shape/ |
| d3-shape | 1.3.7 | BSD-3-Clause | https://d3js.org/d3-shape/ |
| d3-time | 3.1.0 | ISC | https://d3js.org/d3-time/ |
| d3-time-format | 4.1.0 | ISC | https://d3js.org/d3-time-format/ |
| d3-timer | 3.0.1 | ISC | https://d3js.org/d3-timer/ |
| d3-transition | 3.0.1 | ISC | https://d3js.org/d3-transition/ |
| d3-zoom | 3.0.0 | ISC | https://d3js.org/d3-zoom/ |
| dagre-d3-es | 7.0.14 | MIT | https://github.com/tbo47/dagre-es#readme |
| data-urls | 7.0.0 | MIT | https://github.com/jsdom/data-urls#readme |
| date-fns | 4.1.0 | MIT | https://github.com/date-fns/date-fns#readme |
| dayjs | 1.11.19, 1.11.21 | MIT | https://day.js.org |
| debug | 4.4.3 | MIT | https://github.com/debug-js/debug#readme |
| decimal.js | 10.6.0 | MIT | https://github.com/MikeMcl/decimal.js#readme |
| decimal.js-light | 2.5.1 | MIT | https://github.com/MikeMcl/decimal.js-light#readme |
| default-browser | 5.4.0 | MIT | https://github.com/sindresorhus/default-browser#readme |
| default-browser-id | 5.0.1 | MIT | https://github.com/sindresorhus/default-browser-id#readme |
| define-lazy-prop | 3.0.0 | MIT | https://github.com/sindresorhus/define-lazy-prop#readme |
| delaunator | 5.1.0 | ISC | https://github.com/mapbox/delaunator#readme |
| dequal | 2.0.3 | MIT | https://github.com/lukeed/dequal#readme |
| detect-libc | 2.1.2 | Apache-2.0 | https://github.com/lovell/detect-libc#readme |
| detect-node-es | 1.1.0 | MIT | https://github.com/thekashey/detect-node |
| dingbat-to-unicode | 1.0.1 | BSD-2-Clause | https://github.com/mwilliamson/dingbat-to-unicode#readme |
| docx | 9.5.1 | MIT | https://docx.js.org |
| dompurify | 3.4.17 | (MPL-2.0 OR Apache-2.0) | https://github.com/cure53/DOMPurify |
| duck | 0.1.12 | BSD | https://github.com/mwilliamson/duck.js#readme |
| duplexer2 | 0.1.4 | BSD-3-Clause | https://github.com/deoxxa/duplexer2#readme |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 | https://github.com/Brightspace/node-ecdsa-sig-formatter#readme |
| electron-to-chromium | 1.5.414 | ISC | https://github.com/Kilian/electron-to-chromium#readme |
| emoji-regex | 8.0.0 | MIT | https://mths.be/emoji-regex |
| end-of-stream | 1.4.5 | MIT | https://github.com/mafintosh/end-of-stream |
| entities | 8.0.0 | BSD-2-Clause | https://github.com/fb55/entities#readme |
| es-module-lexer | 3.0.4 | MIT | https://github.com/guybedford/es-module-lexer#readme |
| es-toolkit | 1.46.1 | MIT | https://es-toolkit.dev |
| escalade | 3.2.0 | MIT | https://github.com/lukeed/escalade#readme |
| event-target-shim | 5.0.1 | MIT | https://github.com/mysticatea/event-target-shim |
| eventemitter3 | 5.0.4 | MIT | https://github.com/primus/eventemitter3#readme |
| events | 3.3.0 | MIT | https://github.com/Gozala/events#readme |
| exceljs | 4.4.0 | MIT | https://github.com/exceljs/exceljs#readme |
| fast-csv | 4.3.6 | MIT | http://c2fo.github.com/fast-csv |
| fast-json-stable-stringify | 2.1.0 | MIT | https://github.com/epoberezkin/fast-json-stable-stringify |
| fast-png | 6.4.0 | MIT | https://github.com/image-js/fast-png#readme |
| fast-xml-builder | 1.2.0 | MIT | https://github.com/NaturalIntelligence/fast-xml-builder#readme |
| fast-xml-parser | 5.7.1 | MIT | https://github.com/NaturalIntelligence/fast-xml-parser#readme |
| fecha | 4.2.3 | MIT | https://github.com/taylorhakes/fecha |
| fflate | 0.8.3 | MIT | https://101arrowz.github.io/fflate |
| file-saver | 2.0.5 | MIT | https://github.com/eligrey/FileSaver.js#readme |
| forwarded-parse | 2.1.2 | MIT | https://github.com/lpinca/forwarded-parse |
| fs-constants | 1.0.0 | MIT | https://github.com/mafintosh/fs-constants |
| fs.realpath | 1.0.0 | ISC | https://github.com/isaacs/fs.realpath#readme |
| fstream | 1.0.12 | ISC | https://github.com/npm/fstream#readme |
| gensync | 1.0.0-beta.2 | MIT | https://github.com/loganfsmyth/gensync |
| get-caller-file | 2.0.5 | ISC | https://github.com/stefanpenner/get-caller-file#readme |
| get-nonce | 1.0.1 | MIT | https://github.com/theKashey/get-nonce |
| glob | 7.2.3 | ISC | https://github.com/isaacs/node-glob#readme |
| graceful-fs | 4.2.11 | ISC | https://github.com/isaacs/node-graceful-fs#readme |
| gsap | 3.14.2 | Standard 'no charge' license: https://gsap.com/standard-license. | https://gsap.com |
| hachure-fill | 0.5.2 | MIT | https://github.com/pshihn/hachure-fill#readme |
| hash.js | 1.1.7 | MIT | https://github.com/indutny/hash.js |
| history | 5.3.0 | MIT | https://github.com/remix-run/history#readme |
| html-encoding-sniffer | 6.0.0 | MIT | https://github.com/jsdom/html-encoding-sniffer#readme |
| html2canvas | 1.4.1 | MIT | https://html2canvas.hertzen.com |
| http-proxy-agent | 7.0.2 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| https | 1.0.0 | ISC |  |
| https-proxy-agent | 7.0.6 | MIT | https://github.com/TooTallNate/proxy-agents#readme |
| iconv-lite | 0.6.3, 0.7.3 | MIT | https://github.com/pillarjs/iconv-lite |
| ieee754 | 1.2.1 | BSD-3-Clause | https://github.com/feross/ieee754#readme |
| image-size | 1.2.1 | MIT | https://github.com/image-size/image-size#readme |
| immediate | 3.0.6 | MIT | https://github.com/calvinmetcalf/immediate#readme |
| immer | 10.2.0, 11.1.3 | MIT | https://github.com/immerjs/immer#readme |
| import-in-the-middle | 2.0.0, 3.6.0 | Apache-2.0 | https://github.com/nodejs/import-in-the-middle#readme |
| inflight | 1.0.6 | ISC | https://github.com/isaacs/inflight |
| inherits | 2.0.4 | ISC | https://github.com/isaacs/inherits#readme |
| internmap | 1.0.1, 2.0.3 | ISC | https://github.com/mbostock/internmap/ |
| iobuffer | 5.4.0 | MIT | https://github.com/image-js/iobuffer#readme |
| is-docker | 3.0.0 | MIT | https://github.com/sindresorhus/is-docker#readme |
| is-fullwidth-code-point | 3.0.0 | MIT | https://github.com/sindresorhus/is-fullwidth-code-point#readme |
| is-inside-container | 1.0.0 | MIT | https://github.com/sindresorhus/is-inside-container#readme |
| is-potential-custom-element-name | 1.0.1 | MIT | https://github.com/mathiasbynens/is-potential-custom-element-name |
| is-wsl | 3.1.0 | MIT | https://github.com/sindresorhus/is-wsl#readme |
| isarray | 1.0.0 | MIT | https://github.com/juliangruber/isarray |
| isomorphic-dompurify | 3.10.0 | MIT | https://github.com/kkomelin/isomorphic-dompurify#readme |
| jose | 6.2.3 | MIT | https://github.com/panva/jose |
| js-md4 | 0.3.2 | MIT | https://github.com/emn178/js-md4 |
| js-tokens | 4.0.0 | MIT | https://github.com/lydell/js-tokens#readme |
| jsdom | 29.0.2 | MIT | https://github.com/jsdom/jsdom#readme |
| jsesc | 3.1.0 | MIT | https://mths.be/jsesc |
| json5 | 2.2.3 | MIT | http://json5.org/ |
| jsonwebtoken | 9.0.3 | MIT | https://github.com/auth0/node-jsonwebtoken#readme |
| jspdf | 4.2.1 | MIT | https://github.com/parallax/jsPDF |
| jszip | 3.10.1 | (MIT OR GPL-3.0-or-later) | https://github.com/Stuk/jszip#readme |
| jwa | 2.0.1 | MIT | https://github.com/brianloveswords/node-jwa#readme |
| jws | 4.0.1 | MIT | https://github.com/brianloveswords/node-jws#readme |
| katex | 0.16.47 | MIT | https://katex.org |
| khroma | 2.1.0 | Unknown | https://github.com/fabiospampinato/khroma#readme |
| layout-base | 1.0.2, 2.0.1 | MIT | https://github.com/iVis-at-Bilkent/layout-base#readme |
| lazystream | 1.0.1 | MIT | https://github.com/jpommerening/node-lazystream |
| lie | 3.3.0 | MIT | https://github.com/calvinmetcalf/lie#readme |
| listenercount | 1.0.1 | ISC | https://github.com/jden/node-listenercount#readme |
| lodash-es | 4.18.1 | MIT | https://lodash.com/custom-builds |
| lodash.camelcase | 4.3.0 | MIT | https://lodash.com/ |
| lodash.defaults | 4.2.0 | MIT | https://lodash.com/ |
| lodash.difference | 4.5.0 | MIT | https://lodash.com/ |
| lodash.escaperegexp | 4.1.2 | MIT | https://lodash.com/ |
| lodash.flatten | 4.4.0 | MIT | https://lodash.com/ |
| lodash.groupby | 4.6.0 | MIT | https://lodash.com/ |
| lodash.includes | 4.3.0 | MIT | https://lodash.com/ |
| lodash.isboolean | 3.0.3 | MIT | https://lodash.com/ |
| lodash.isequal | 4.5.0 | MIT | https://lodash.com/ |
| lodash.isfunction | 3.0.9 | MIT | https://lodash.com/ |
| lodash.isinteger | 4.0.4 | MIT | https://lodash.com/ |
| lodash.isnil | 4.0.0 | MIT | https://lodash.com/ |
| lodash.isnumber | 3.0.3 | MIT | https://lodash.com/ |
| lodash.isplainobject | 4.0.6 | MIT | https://lodash.com/ |
| lodash.isstring | 4.0.1 | MIT | https://lodash.com/ |
| lodash.isundefined | 3.0.1 | MIT | https://lodash.com/ |
| lodash.once | 4.1.1 | MIT | https://lodash.com/ |
| lodash.union | 4.6.0 | MIT | https://lodash.com/ |
| lodash.uniq | 4.5.0 | MIT | https://lodash.com/ |
| logform | 2.7.0 | MIT | https://github.com/winstonjs/logform#readme |
| long | 5.3.2 | Apache-2.0 | https://github.com/dcodeIO/long.js#readme |
| lop | 0.4.2 | BSD-2-Clause | https://github.com/mwilliamson/lop#readme |
| lru-cache | 5.1.1 | ISC | https://github.com/isaacs/node-lru-cache#readme |
| lru-cache | 11.3.5 | BlueOak-1.0.0 | https://github.com/isaacs/node-lru-cache#readme |
| lucide-react | 0.555.0 | ISC | https://lucide.dev |
| mammoth | 1.11.0 | BSD-2-Clause | https://github.com/mwilliamson/mammoth.js#readme |
| marked | 16.4.2 | MIT | https://marked.js.org |
| mdn-data | 2.27.1 | CC0-1.0 | https://developer.mozilla.org |
| mermaid | 11.16.1 | MIT | https://github.com/mermaid-js/mermaid#readme |
| minimalistic-assert | 1.0.1 | ISC | https://github.com/calvinmetcalf/minimalistic-assert |
| minimatch | 3.1.5, 5.1.9 | ISC | https://github.com/isaacs/minimatch#readme |
| minimist | 1.2.8 | MIT | https://github.com/minimistjs/minimist |
| mkdirp | 0.5.6 | MIT | https://github.com/substack/node-mkdirp#readme |
| mlly | 1.8.0 | MIT | https://github.com/unjs/mlly#readme |
| module-details-from-path | 1.0.4 | MIT | https://github.com/watson/module-details-from-path#readme |
| ms | 2.1.3 | MIT | https://github.com/vercel/ms#readme |
| mssql | 12.7.0 | MIT | https://github.com/tediousjs/node-mssql#readme |
| nanoid | 3.3.18, 5.1.16 | MIT | https://github.com/ai/nanoid#readme |
| native-duplexpair | 1.0.0 | MIT | https://github.com/tediousjs/native-duplexpair#readme |
| next | 16.4.1 | MIT | https://nextjs.org |
| next-auth | 5.0.0-beta.32 | ISC | https://nextjs.authjs.dev |
| node-releases | 2.0.53 | MIT | https://github.com/chicoxyzzy/node-releases#readme |
| normalize-path | 3.0.0 | MIT | https://github.com/jonschlinkert/normalize-path |
| oauth4webapi | 3.8.6 | MIT | https://github.com/panva/oauth4webapi |
| once | 1.4.0 | ISC | https://github.com/isaacs/once#readme |
| open | 10.2.0 | MIT | https://github.com/sindresorhus/open#readme |
| option | 0.2.4 | BSD-2-Clause | https://github.com/mwilliamson/node-options#readme |
| package-manager-detector | 1.6.0 | MIT | https://github.com/antfu-collective/package-manager-detector#readme |
| pako | 1.0.11, 2.1.0 | (MIT AND Zlib) | https://github.com/nodeca/pako#readme |
| parse5 | 8.0.1 | MIT | https://parse5.js.org |
| path-data-parser | 0.1.0 | MIT | https://github.com/pshihn/path-data-parser#readme |
| path-expression-matcher | 1.5.0 | MIT | https://github.com/NaturalIntelligence/path-expression-matcher#readme |
| path-is-absolute | 1.0.1 | MIT | https://github.com/sindresorhus/path-is-absolute#readme |
| pathe | 2.0.3 | MIT | https://github.com/unjs/pathe#readme |
| pdfjs-dist | 5.4.530 | Apache-2.0 | https://mozilla.github.io/pdf.js/ |
| performance-now | 2.1.0 | MIT | https://github.com/braveg1rl/performance-now |
| pg-int8 | 1.0.1 | ISC | https://github.com/charmander/pg-int8#readme |
| pg-protocol | 1.14.0 | MIT | https://github.com/brianc/node-postgres#readme |
| pg-types | 2.2.0 | MIT | https://github.com/brianc/node-pg-types |
| picocolors | 1.1.1 | ISC | https://github.com/alexeyraspopov/picocolors#readme |
| pkg-types | 1.3.1 | MIT | https://github.com/unjs/pkg-types#readme |
| playwright | 1.60.0 | Apache-2.0 | https://playwright.dev |
| playwright-core | 1.60.0 | Apache-2.0 | https://playwright.dev |
| points-on-curve | 0.2.0 | MIT | https://github.com/pshihn/bezier-points#readme |
| points-on-path | 0.2.1 | MIT | https://github.com/pshihn/points-on-path#readme |
| postcss | 8.5.23 | MIT | https://postcss.org/ |
| postgres-array | 2.0.0 | MIT | https://github.com/bendrucker/postgres-array#readme |
| postgres-bytea | 1.0.1 | MIT | https://github.com/bendrucker/postgres-bytea#readme |
| postgres-date | 1.0.7 | MIT | https://github.com/bendrucker/postgres-date#readme |
| postgres-interval | 1.2.0 | MIT | https://github.com/bendrucker/postgres-interval#readme |
| pptxgenjs | 4.0.1 | MIT | https://gitbrent.github.io/PptxGenJS/ |
| preact | 10.24.3 | MIT | https://preactjs.com |
| preact-render-to-string | 6.5.11 | MIT | https://github.com/preactjs/preact-render-to-string |
| priorityqueuejs | 2.0.0 | MIT | https://github.com/janogonzalez/priorityqueuejs#readme |
| process | 0.11.10 | MIT | https://github.com/shtylman/node-process#readme |
| process-nextick-args | 2.0.1 | MIT | https://github.com/calvinmetcalf/process-nextick-args |
| protobufjs | 7.6.5 | BSD-3-Clause | https://protobufjs.github.io/protobuf.js/ |
| punycode | 2.3.1 | MIT | https://mths.be/punycode |
| queue | 6.0.2 | MIT | https://github.com/jessetane/queue#readme |
| raf | 3.4.1 | MIT | https://github.com/chrisdickinson/raf#readme |
| react | 19.2.3 | MIT | https://react.dev/ |
| react-dom | 19.2.3 | MIT | https://react.dev/ |
| react-is | 16.13.1 | MIT | https://reactjs.org/ |
| react-redux | 9.2.0 | MIT | https://github.com/reduxjs/react-redux |
| react-remove-scroll | 2.7.2 | MIT | https://github.com/theKashey/react-remove-scroll#readme |
| react-remove-scroll-bar | 2.3.8 | MIT | https://github.com/theKashey/react-remove-scroll-bar#readme |
| react-style-singleton | 2.2.3 | MIT | https://github.com/theKashey/react-style-singleton#readme |
| readable-stream | 2.3.8, 3.6.2, 4.7.0 | MIT | https://github.com/nodejs/readable-stream |
| readdir-glob | 1.1.3 | Apache-2.0 | https://github.com/Yqnn/node-readdir-glob |
| recharts | 3.7.0 | MIT | https://github.com/recharts/recharts |
| redux | 5.0.1 | MIT | http://redux.js.org |
| redux-thunk | 3.1.0 | MIT | https://github.com/reduxjs/redux-thunk |
| regenerator-runtime | 0.13.11 | MIT | https://github.com/facebook/regenerator/tree/main#readme |
| require-directory | 2.1.1 | MIT | https://github.com/troygoode/node-require-directory/ |
| require-from-string | 2.0.2 | MIT | https://github.com/floatdrop/require-from-string#readme |
| require-in-the-middle | 8.0.1 | MIT | https://github.com/nodejs/require-in-the-middle#readme |
| reselect | 5.1.1 | MIT | https://github.com/reduxjs/reselect#readme |
| rgbcolor | 1.0.1 | MIT | https://github.com/yetzt/node-rgbcolor#readme |
| rimraf | 2.7.1 | ISC | https://github.com/isaacs/rimraf#readme |
| robust-predicates | 3.0.3 | Unlicense | https://github.com/mourner/robust-predicates#readme |
| roughjs | 4.6.6 | MIT | https://roughjs.com |
| run-applescript | 7.1.0 | MIT | https://github.com/sindresorhus/run-applescript#readme |
| rw | 1.3.3 | BSD-3-Clause | https://github.com/mbostock/rw |
| safe-buffer | 5.1.2, 5.2.1 | MIT | https://github.com/feross/safe-buffer |
| safe-stable-stringify | 2.5.0 | MIT | https://github.com/BridgeAR/safe-stable-stringify#readme |
| safer-buffer | 2.1.2 | MIT | https://github.com/ChALkeR/safer-buffer#readme |
| sax | 1.4.4 | BlueOak-1.0.0 | https://github.com/isaacs/sax-js#readme |
| saxes | 5.0.1, 6.0.0 | ISC | https://github.com/lddubeau/saxes#readme |
| scheduler | 0.27.0 | MIT | https://react.dev/ |
| semaphore | 1.1.0 | Unknown | https://github.com/abrkn/semaphore.js |
| semver | 6.3.1, 7.8.5 | ISC | https://github.com/npm/node-semver#readme |
| server-only | 0.0.1 | MIT | https://reactjs.org/ |
| setimmediate | 1.0.5 | MIT | https://github.com/YuzuJS/setImmediate#readme |
| sharp | 0.35.5 | Apache-2.0 | https://sharp.pixelplumbing.com |
| source-map-js | 1.2.2 | BSD-3-Clause | https://github.com/7rulnik/source-map-js |
| sprintf-js | 1.0.3, 1.1.3 | BSD-3-Clause | https://github.com/alexei/sprintf.js#readme |
| stackblur-canvas | 2.7.0 | MIT | http://www.quasimondo.com/StackBlurForCanvas/StackBlurDemo.html |
| string_decoder | 1.1.1, 1.3.0 | MIT | https://github.com/nodejs/string_decoder |
| string-width | 4.2.3 | MIT | https://github.com/sindresorhus/string-width#readme |
| strip-ansi | 6.0.1 | MIT | https://github.com/chalk/strip-ansi#readme |
| strnum | 2.2.3 | MIT | https://github.com/NaturalIntelligence/strnum#readme |
| styled-jsx | 5.1.6 | MIT | https://github.com/vercel/styled-jsx#readme |
| stylis | 4.3.6 | MIT | https://github.com/thysultan/stylis.js |
| svg-pathdata | 6.0.3 | MIT | https://github.com/nfroidure/svg-pathdata#readme |
| swiper | 12.1.2 | MIT | https://swiperjs.com |
| swr | 2.3.8 | MIT | https://swr.vercel.app |
| symbol-tree | 3.2.4 | MIT | https://github.com/jsdom/js-symbol-tree#symbol-tree |
| tar-stream | 2.2.0 | MIT | https://github.com/mafintosh/tar-stream |
| tarn | 3.1.2 | MIT | https://github.com/knex/tarn.js#readme |
| tedious | 20.0.0 | MIT | https://github.com/tediousjs/tedious |
| text-segmentation | 1.0.3 | MIT | https://github.com/niklasvh/text-segmentation |
| tiny-invariant | 1.3.3 | MIT | https://github.com/alexreardon/tiny-invariant#readme |
| tinyexec | 1.3.0 | MIT | https://github.com/tinylibs/tinyexec#readme |
| tldts | 7.0.28 | MIT | https://github.com/remusao/tldts#readme |
| tldts-core | 7.0.28 | MIT | https://github.com/remusao/tldts#readme |
| tmp | 0.2.7 | MIT | http://github.com/raszi/node-tmp |
| tough-cookie | 6.0.1 | BSD-3-Clause | https://github.com/salesforce/tough-cookie |
| tr46 | 6.0.0 | MIT | https://github.com/jsdom/tr46#readme |
| traverse | 0.3.9 | MIT/X11 | https://github.com/substack/js-traverse#readme |
| triple-beam | 1.4.1 | MIT | https://github.com/winstonjs/triple-beam#readme |
| ts-dedent | 2.2.0 | MIT | https://github.com/tamino-martinius/node-ts-dedent#readme |
| tslib | 2.8.1 | 0BSD | https://www.typescriptlang.org/ |
| ufo | 1.6.3 | MIT | https://github.com/unjs/ufo#readme |
| underscore | 1.13.8 | MIT | https://underscorejs.org |
| undici | 7.30.1 | MIT | https://undici.nodejs.org |
| undici-types | 6.21.0, 7.16.0, 8.3.0 | MIT | https://undici.nodejs.org |
| unzipper | 0.10.14 | MIT | https://github.com/ZJONSSON/node-unzipper#readme |
| update-browserslist-db | 1.3.1 | MIT | https://github.com/browserslist/update-db#readme |
| use-callback-ref | 1.3.3 | MIT | https://github.com/theKashey/use-callback-ref#readme |
| use-sidecar | 1.1.3 | MIT | https://github.com/theKashey/use-sidecar |
| use-sync-external-store | 1.6.0 | MIT | https://github.com/facebook/react#readme |
| util-deprecate | 1.0.2 | MIT | https://github.com/TooTallNate/util-deprecate |
| utrie | 1.0.2 | MIT | https://github.com/niklasvh/utrie |
| uuid | 11.1.1, 8.3.2 | MIT | https://github.com/uuidjs/uuid#readme |
| victory-vendor | 37.3.6 | MIT AND ISC | https://commerce.nearform.com/open-source/victory |
| w3c-xmlserializer | 5.0.0 | MIT | https://github.com/jsdom/w3c-xmlserializer#readme |
| webidl-conversions | 8.0.1 | BSD-2-Clause | https://github.com/jsdom/webidl-conversions#readme |
| whatwg-mimetype | 5.0.0 | MIT | https://github.com/jsdom/whatwg-mimetype#readme |
| whatwg-url | 16.0.1 | MIT | https://github.com/jsdom/whatwg-url#readme |
| winston-transport | 4.9.0 | MIT | https://github.com/winstonjs/winston-transport#readme |
| wrap-ansi | 7.0.0 | MIT | https://github.com/chalk/wrap-ansi#readme |
| wrappy | 1.0.2 | ISC | https://github.com/npm/wrappy |
| wsl-utils | 0.1.0 | MIT | https://github.com/sindresorhus/wsl-utils#readme |
| xml | 1.0.1 | MIT | http://github.com/dylang/node-xml |
| xml-js | 1.6.11 | MIT | https://github.com/nashwaan/xml-js#readme |
| xml-name-validator | 5.0.0 | Apache-2.0 | https://github.com/jsdom/xml-name-validator#readme |
| xml-naming | 0.1.0 | MIT | https://github.com/NaturalIntelligence/xml-naming#readme |
| xmlbuilder | 10.1.1 | MIT | http://github.com/oozcitak/xmlbuilder-js |
| xmlchars | 2.2.0 | MIT | https://github.com/lddubeau/xmlchars#readme |
| xtend | 4.0.2 | MIT | https://github.com/Raynos/xtend |
| y18n | 5.0.8 | ISC | https://github.com/yargs/y18n |
| yallist | 3.1.1 | ISC | https://github.com/isaacs/yallist#readme |
| yaml | 2.9.0 | ISC | https://eemeli.org/yaml/ |
| yargs | 17.7.3 | MIT | https://yargs.js.org/ |
| yargs-parser | 21.1.1 | ISC | https://github.com/yargs/yargs-parser#readme |
| zip-stream | 4.1.1 | MIT | https://github.com/archiverjs/node-zip-stream |
| zod | 4.6.6 | MIT | https://zod.dev |
| zustand | 4.5.7 | MIT | https://github.com/pmndrs/zustand |
