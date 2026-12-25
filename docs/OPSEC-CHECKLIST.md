# Operator OPSEC checklist

Use `[ ]` before completion and `[x]` only after independently checking it.

| Status | Control | Why | How |
|---|---|---|---|
| [ ] | GitHub MFA with hardware security key | Protects workflow, releases and checkpoint signer | Enable two security keys, keep recovery offline, review login history |
| [ ] | Protected default branch and two approvals | Stops one compromised account merging deploy changes | Require reviews, status checks, signed commits where practical |
| [ ] | Separate admin device | Limits browser/session malware reach | Use dedicated patched laptop, no daily browsing, full-disk encryption |
| [ ] | CI secret inventory | Unknown credentials cannot be rotated reliably | List `CHECKPOINT_SIGNING_KEY`, `LIVEKIT_SECRET`, cloud, registry, deploy and backup secrets |
| [ ] | Domain/DNS/VPS inventory | Ownership and takeover paths remain visible | Record registrar, DNS, VPS, billing owner, renewal and recovery contacts |
| [ ] | SSH MFA and allowlist | Reduces host takeover | Disable password SSH, use hardware-backed keys, VPN/allowlist and audit logs |
| [ ] | Deployment pipeline review | Prevents unreviewed image or artifact replacement | Pin actions/images, inspect lockfiles, protected environments and rollback path |
| [ ] | Checkpoint key separation | Server compromise must not mint trusted roots | Keep CI signer outside runtime host, rotate through documented procedure |
| [ ] | Encrypted volume and backup | Protects powered-off data and backup media | Follow disk encryption guide, use restic/Borg and run restore drills |
| [ ] | Public port review | Prevents direct API/SFU bypass of TLS policy | Bind services privately, inspect firewall and `ss -tlnp` |
| [ ] | Incident rehearsal | Reduces recovery delay | Walk through server, signer, domain and dependency-CVE playbooks quarterly |
