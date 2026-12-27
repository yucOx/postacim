## Key transparency bootstrap diagnosis

After logging into the affected account in the browser, copy its session cookie and run:

```sh
POSTACIM_COOKIE='session=REDACTED' npx tsx tools/kt-bootstrap-diagnose.mjs
```

Optional `POSTACIM_URL` overrides instance URL. Script fetches `/bootstrap`, `/keys/log`, `/keys/log/head`, and each inclusion proof, then prints the first failing layer. It does not write credentials or mutate server state.
