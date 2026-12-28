# BOXBAY AI · Jebel Ali

BOXBAY AI is an independent, browser-native demonstration of predictive storage intelligence. The live demo starts with 45 stored containers, 64 individually accessible cells and an incoming electronics shipment. Predict dwell for a named vendor, review the recommendation and place the container. The presenter can change handling priority or choose a feasible rack, row and column.

The operating data, vendor profiles, vessels, equipment dimensions and financial rates are synthetic. The miniature layout is inspired by high-bay storage at Jebel Ali. Public port volumes are contextual and never used as facility inputs.

## Run locally

Use Node.js 22.12 or newer.

```sh
npm ci
npm run dev
```

Open [the demo](http://localhost:5173/) or [Engineering](http://localhost:5173/engineering). Python and a network inference service are unnecessary at runtime.

## Reproduce the trained artifacts

Use Python 3.11. On Apple Silicon, XGBoost may require Homebrew's `libomp`.

```sh
python3.11 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r ml/requirements.txt
npm run generate:data
npm run train:model
npm run export:model
npm run benchmark
```

Generation defaults to 150,000 synthetic container records and 1,826 daily records for 2022–2026. The models train through June 2026, calibrate on July–September and test on October–December. The CLI accepts a seed and row count. Large CSVs are generated under `data/synthetic` locally. The versioned portable trees, synthetic demo inputs, numerical evidence and Python parity fixtures are committed. `train:model` trains and exports and `export:model` republishes the local trained output. Bump the model version and its browser contract when publishing changed artifacts at a new immutable URL.

The Engineering page links to a versioned ZIP of `containers.csv`, `daily-demand.csv`, and `dataset-manifest.json`. When publishing a model version, package those files from `data/synthetic` into `apps/web/public/evidence/training-data-<model-version>.zip`. The CSV hashes must match `generatedFrom` in the model evaluation.

## Verify

```sh
npm run lint
npm test
python3 -m unittest discover -s tests -p test_data.py
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright starts and stops a temporary Vite preview. The tests reject requests for APIs, external services and recordings during the executive workflow. The benchmark command uses the same browser simulation functions on matched workload inputs and exports only numerical summaries.

## Deploy to Netlify

Connect the repository as one Netlify site. The checked-in configuration runs `npm run build`, publishes `apps/web/dist`, routes direct SPA requests, and sets cache and security headers. The build consumes existing model files. No environment variables or cloud services are required. Assign `boxbay.axvrma.com` in Netlify and configure its DNS through the domain account.

- [Three-minute executive walkthrough](docs/demo/executive-walkthrough.md)
- [Engineering and reproducibility notes](docs/engineering/system.md)

## License

Licensed under the [Apache License 2.0](LICENSE). Copyright 2026 [Abhishek Verma](https://axvrma.com).

You are welcome to use, change and share this code. If you redistribute it or something built from it, keep the license and the attribution in [NOTICE](NOTICE), and state what you changed. Suggested credit:

> Based on [BoxBay AI](https://github.com/axvrma/boxbay-ai) by [Abhishek Verma](https://axvrma.com)

This is an independent simulation. BOXBAY, DP World and Jebel Ali names and marks belong to their owners; the license grants no rights to them.
