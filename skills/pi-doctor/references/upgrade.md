# Check a pi update

Find what a pi release breaks in the files pi loads from here. Change nothing until the user asks for the fixes.

There are two cases. The user starts both with `/pi-dev upgrade`, which puts the versions into the request:

- **Before the update:** `/pi-dev upgrade` or `/pi-dev upgrade <newer version>` downloads that version next to the installed one. Pass it to `pi_dev` as `version`. Pi itself is not updated.
- **After the update:** `/pi-dev upgrade <older version>` names the version the user came from. Leave `version` out: the installed pi is the target.

If neither was started, ask the user to do so, or ask which version they came from.

1. **Read the changes:** `pi_dev` with `action: "changelog"`, `from` the old version and, before the update, `version` the new one. It prints breaking changes, changes, removals and new features, not bug fixes.
2. **Check the files:** `pi_dev` with `action: "doctor"` and `load: true`. Before the update run it twice, without and with `version`, to separate old problems from new ones.
3. **Compare the changelog with the code.** Types catch removed names. They miss changed timing, defaults and behavior. Search the user's files for each changed API, event and setting.
4. **Look at copies of pi's examples,** such as `extensions/subagent/`. They do not update themselves.
5. **Run the tests of the extensions,** with the target version in their `devDependencies`. That changes files, so ask first.

Report:

- **Breaks:** file, cause from the changelog, fix
- **Changes behavior:** file, what differs
- **Replaceable:** own code that pi now does itself, only when it clearly covers the use
- **Verdict:** safe to update, or what to fix first

Then ask whether to apply the fixes. The user updates pi.
