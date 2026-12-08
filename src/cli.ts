#!/usr/bin/env node
import { Command, type OptionValues } from "commander";
import { CLI_NAME, CLI_VERSION } from "./identity.js";
import { listAdapters } from "./adapters/registry.js";
import { formatCheckReport, runCheck } from "./commands/check.js";
import {
  applyPreparedInit,
  formatInitResult,
  InitCommandError,
  prepareInit,
} from "./commands/init.js";
import {
  applyPreparedUpdate,
  formatUpdatePreview,
  prepareUpdate,
  runInteractiveUpdate,
  UpdateCommandError,
} from "./commands/update.js";

const program = new Command();

program
  .name(CLI_NAME)
  .description(
    "Install and maintain AI coding workflows safely across projects.",
  )
  .version(CLI_VERSION);

program
  .command("check")
  .description("Inspect a project's Pitcrew installation without modifying it.")
  .argument("[target]", "Existing project directory", ".")
  .option("--json", "Print machine-readable JSON output")
  .action(async (target: string, options: OptionValues) => {
    const outcome = await runCheck({ targetPath: target });

    if (outcome.kind === "report") {
      console.log(
        formatCheckReport(outcome.result.report, Boolean(options.json)),
      );
      process.exitCode = outcome.result.exitCode;
      return;
    }

    if (options.json) {
      console.error(
        JSON.stringify({
          error: outcome.message,
          code: outcome.code,
        }),
      );
    } else {
      console.error(`pitcrew check: ${outcome.message}`);
    }

    process.exitCode = outcome.exitCode;
  });

program
  .command("update")
  .description("Preview and apply approved updates to a Pitcrew installation.")
  .argument("[target]", "Existing project directory", ".")
  .option("--force", "Choose upstream content for eligible locally modified managed files")
  .option("--approve <path>", "Explicitly approve one exact file destination; repeat for every file", collect, [])
  .option("--json", "Print machine-readable output")
  .action(async (target: string, options: OptionValues) => {
    try {
      let prepared = await prepareUpdate({ targetPath: target, force: Boolean(options.force) });
      if (!options.json) console.log(formatUpdatePreview(prepared));
      let approvedPaths = options.approve as string[];
      if (!options.json && !options.force && approvedPaths.length === 0 && process.stdin.isTTY && process.stdout.isTTY) {
        const interactive = await runInteractiveUpdate(prepared);
        prepared = interactive.prepared;
        approvedPaths = [...interactive.approvedPaths];
        console.log("\nReviewed update plan:");
        console.log(formatUpdatePreview(prepared));
      }
      if (approvedPaths.length === 0 && prepared.requiredApprovalPaths.length > 0) {
        if (options.json) console.log(formatUpdatePreview(prepared, true));
        process.exitCode = 2;
        return;
      }
      const result = await applyPreparedUpdate(prepared, approvedPaths);
      const summary = {
        transactionId: result.transactionId,
        status: result.status,
        updated: prepared.plan.operations.map((operation) => operation.destination),
        preserved: prepared.plan.preserved,
        skipped: prepared.plan.skipped,
        unresolved: prepared.unresolved,
        lockReleaseFailed: result.lockReleaseFailed === true,
      };
      if (options.json) console.log(JSON.stringify({ preview: JSON.parse(formatUpdatePreview(prepared, true)), result: summary }, null, 2));
      else {
        console.log("\nUpdate transaction committed.");
        console.log(`  Transaction: ${summary.transactionId}`);
        console.log(`  Updated: ${summary.updated.length}`);
        if (summary.preserved.length) console.log(`  Preserved local files: ${summary.preserved.join(", ")}`);
        if (summary.skipped.length) console.log(`  Skipped: ${summary.skipped.join(", ")}`);
        if (summary.unresolved.length) console.log(`  Needs manual review: ${summary.unresolved.join(", ")}`);
        if (summary.lockReleaseFailed) console.log("  Warning: the update committed, but its mutation lock could not be released. Preserve the lock file for review before another mutation.");
      }
      process.exitCode = summary.unresolved.length ? 2 : 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected error";
      if (options.json) console.error(JSON.stringify({ error: message, code: error instanceof UpdateCommandError ? error.code : "OPERATIONAL_FAILURE" }));
      else console.error(`pitcrew update: ${message}`);
      process.exitCode = error instanceof UpdateCommandError && error.code === "INVALID_INPUT" ? 3 : error instanceof UpdateCommandError && error.code === "APPROVAL_MISMATCH" ? 2 : 1;
    }
  });

program
  .command("adapters")
  .description("List the AI coding tools supported by Pitcrew.")
  .action(() => {
    const adapters = listAdapters();
    console.log("Supported AI coding tools:\n");
    for (const adapter of adapters) {
      console.log(`  ${adapter.metadata.displayName} (${adapter.id})`);
      console.log(`    ${adapter.metadata.description}`);
    }
  });

program
  .command("init")
  .description(
    "Preview or install the shared core workflow in an existing project.",
  )
  .argument("[target]", "Existing project directory", ".")
  .option(
    "--profile <profile>",
    "Workflow profile (minimal, standard, strict)",
    "standard",
  )
  .option(
    "--adapter <adapter>",
    "Selected adapter ID; repeat to select multiple adapters",
    collect,
    [],
  )
  .option(
    "--agent <adapters>",
    "Comma-separated adapter IDs (for example: claude,codex,opencode)",
    collect,
    [],
  )
  .option(
    "--project-name <name>",
    "Project name used in generated workflow documents",
  )
  .option(
    "--summary <text>",
    "Short project summary used in generated workflow documents",
  )
  .option("--dry-run", "Preview only; never modify the target directory")
  .option(
    "--approve <path>",
    "Explicitly approve one exact file destination; repeat for every file",
    collect,
    [],
  )
  .option("--json", "Print machine-readable output")
  .action(async (target: string, options: OptionValues) => {
    try {
      if (options.dryRun && options.approve.length > 0) {
        throw new InitCommandError(
          "INVALID_INPUT",
          "--dry-run cannot be combined with --approve.",
        );
      }
      const prepared = await prepareInit({
        targetPath: target,
        profile: options.profile,
        adapters: [
          ...(options.adapter as string[]),
          ...(options.agent as string[]).flatMap((value) =>
            value
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ],
        projectName: options.projectName,
        projectSummary: options.summary,
      });

      if (options.dryRun || options.approve.length === 0) {
        if (options.json) {
          console.log(formatInitResult(prepared, true));
        } else {
          console.log(formatInitResult(prepared));
          if (!options.dryRun)
            console.log(
              "\nPreview only. No files were changed. Supply --approve for every listed path to apply this plan.",
            );
        }
        process.exitCode = prepared.conflicts.length > 0 ? 2 : 0;
        return;
      }

      const result = await applyPreparedInit(
        prepared,
        options.approve as string[],
      );
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              detection: prepared.detection,
              preview: prepared.preview,
              transaction: result.transaction,
              lockReleaseFailed: result.transaction.lockReleaseFailed === true,
              manifestPath: result.manifestPath,
              preservedConflicts: result.conflicts.map((item) => ({
                destination: item.destination,
                kind: item.kind,
                reason: item.reason,
              })),
            },
            null,
            2,
          ),
        );
      } else {
        console.log(formatInitResult(prepared));
        console.log("\nInstallation committed.");
        console.log(`  Transaction: ${result.transaction.transactionId}`);
        if (result.transaction.lockReleaseFailed) {
          console.log("  Warning: the installation committed, but its mutation lock could not be released. Preserve the lock file for review before another mutation.");
        }
        console.log(`  Manifest: ${result.manifestPath}`);
        const changedFiles = result.transaction.applied.filter(
          (item) => item.kind === "createFile" || item.kind === "updateFile",
        );
        console.log(`  Files written: ${changedFiles.length}`);
        for (const file of changedFiles) console.log(`    ${file.destination}`);
        if (result.conflicts.length) {
          console.log("\nExisting content was preserved at these paths:");
          for (const conflict of result.conflicts)
            console.log(
              `  ${conflict.destination}: ${conflict.reason ?? conflict.kind}`,
            );
        }
      }
      process.exitCode = result.conflicts.length > 0 ? 2 : 0;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unexpected error";
      if (options.json)
        console.error(
          JSON.stringify({
            error: message,
            code:
              error instanceof InitCommandError
                ? error.code
                : "OPERATIONAL_FAILURE",
          }),
        );
      else console.error(`pitcrew init: ${message}`);
      const nodeCode =
        error instanceof Error && "code" in error ? String(error.code) : "";
      const expectedOperational =
        error instanceof InitCommandError ||
        (error instanceof Error &&
          [
            "TargetInspectionError",
            "ManifestStorageError",
            "InstallTransactionError",
            "SafeFileReadError",
          ].includes(error.name)) ||
        ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "EEXIST"].includes(nodeCode);
      process.exitCode =
        error instanceof InitCommandError && error.code === "INVALID_INPUT"
          ? 3
          : error instanceof InitCommandError &&
              (error.code === "APPROVAL_MISMATCH" ||
                error.code === "NO_INSTALLABLE_FILES")
            ? 2
            : expectedOperational
              ? 1
              : 4;
    }
  });

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

program.parse();
