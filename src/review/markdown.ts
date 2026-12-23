import {
  MAX_DISPLAY_TEXT,
  MAX_LIMITATION_TEXT,
  MAX_MARKDOWN_BYTES,
  sanitizeMarkdownEvidencePath,
  sanitizeMarkdownText,
} from "./sanitize.js";
import type { ReviewOutputBase } from "./output.js";

const TRUNCATION_NOTE = "\n[Report truncated to the KASP Markdown length limit.]\n";
const RESERVED_BYTES = Buffer.byteLength(TRUNCATION_NOTE, "utf8");

function renderReviewMarkdown(model: ReviewOutputBase): string {
  const lines: string[] = [];
  let bytes = 0;
  let truncated = false;

  const push = (line = ""): boolean => {
    const next = `${line}\n`;
    const nextBytes = Buffer.byteLength(next, "utf8");
    if (bytes + nextBytes > MAX_MARKDOWN_BYTES - RESERVED_BYTES) {
      truncated = true;
      return false;
    }
    lines.push(line);
    bytes += nextBytes;
    return true;
  };

  const text = (value: unknown, maxLength = MAX_LIMITATION_TEXT): string =>
    sanitizeMarkdownText(value, maxLength);

  push("# KASP review report");
  push();
  push(`- Schema: ${text(model.report.schemaVersion, 64)}`);
  push(`- Rule set: ${text(model.ruleSetVersion, 64)}`);
  push(`- As of (UTC): ${text(model.asOf, 40)}`);
  push(`- Project: ${text(model.report.projectVersion, 64)}`);
  push(`- Data origin: ${text(model.dataOrigin, 64)}`);
  push(`- Policy ID: ${text(model.policyId, 128)}`);
  push(`- Policy trust: ${text(model.policyTrustStatus, 64)}`);
  push(`- Target: ${text(model.targetVersion, 64)}`);
  push(
    `- Baseline: ${text(model.baselineStatus, 64)} (imported draft, not an approval)`,
  );
  push(`- Outcome: ${text(model.outcome, 64)}`);
  push(`- Budget comparison: ${text(model.report.budgetComparison, 64)}`);
  push(`- TTL comparison: ${text(model.ttlComparison, 64)}`);
  push(`- Overall status: ${text(model.overallStatus, 64)}`);
  push(
    "- Authorization: not granted; no approval parameters, payment execution, or shell commands are produced.",
  );
  if (model.findingsOmitted > 0) {
    push(
      `- Findings omitted by projection: ${text(String(model.findingsOmitted), 32)} (errors are preserved first)`,
    );
  }

  if (!push()) return finish(lines, truncated);

  push("## Coverage");
  push();
  push("Compared:");
  push();
  for (const entry of model.coverage.compared) {
    if (!push(`- ${text(entry, 64)}`)) break;
  }
  push();
  push("Not modeled:");
  push();
  for (const entry of model.coverage.notModeled) {
    if (!push(`- ${text(entry, 64)}`)) break;
  }

  push();
  push("## Findings");
  push();
  if (model.report.findings.length === 0) {
    push("- None.");
  }
  for (const finding of model.report.findings) {
    if (!push()) break;
    const heading = `- ${text(finding.ruleId, 64)} (${text(
      finding.severity,
      32,
    )}, ${text(finding.constraintClass, 64)}): ${text(
      finding.message,
      MAX_DISPLAY_TEXT,
    )}`;
    if (!push(heading)) break;
    if (
      !push(
        `  - Expected: ${text(finding.expectedSource.sourceId, 128)} ${sanitizeMarkdownEvidencePath(
          finding.expectedSource.evidencePath,
          "/unknown",
        )}`,
      )
    ) {
      break;
    }
    if (
      !push(
        `  - Actual: ${text(finding.actualSource.sourceId, 128)} ${sanitizeMarkdownEvidencePath(
          finding.actualSource.evidencePath,
          "/unknown",
        )}`,
      )
    ) {
      break;
    }
  }

  push();
  push("## Capabilities");
  push();
  if (model.capabilities.length === 0) {
    push("- None.");
  }
  for (const entry of model.capabilities) {
    if (
      !push(
        `- ${text(entry.constraintId, 128)}: ${text(
          entry.constraintClass,
          64,
        )} (target ${text(entry.targetVersion, 64)}) — ${text(
          entry.reason,
          MAX_DISPLAY_TEXT,
        )}`,
      )
    ) {
      break;
    }
  }

  push();
  push("## Payment source");
  push();
  push(`- Preferred: ${text(model.paymentSource.preferred, 64)}`);
  push(
    `- Allowed: ${text(model.paymentSource.allowed.join(", ") || "none", 256)}`,
  );
  push(
    `- Disallowed: ${text(
      model.paymentSource.disallowed.join(", ") || "none",
      256,
    )}`,
  );
  push(`- Draft source: ${text(model.paymentSource.draftSource, 64)}`);
  push(`- Evidence status: ${text(model.paymentSource.evidenceStatus, 64)}`);
  push(`- Reported source: ${text(model.paymentSource.reportedSource, 64)}`);
  push(`- Runtime source: ${text(model.paymentSource.runtimeSource, 64)}`);
  if (model.paymentSource.externalConditions.length > 0) {
    push();
    push("External conditions:");
    push();
    for (const condition of model.paymentSource.externalConditions) {
      if (
        !push(
          `- ${text(condition.code, 128)}: ${text(
            condition.message,
            MAX_LIMITATION_TEXT,
          )}`,
        )
      ) {
        break;
      }
    }
  }

  push();
  push("## Limitations");
  push();
  if (model.report.limitations.length === 0) {
    push("- None.");
  }
  for (const limitation of model.report.limitations) {
    if (!push(`- ${text(limitation, MAX_LIMITATION_TEXT)}`)) break;
  }

  return finish(lines, truncated);
}

function finish(lines: readonly string[], truncated: boolean): string {
  if (!truncated) {
    return `${lines.join("\n")}\n`;
  }
  return `${lines.join("\n")}${TRUNCATION_NOTE}`;
}

export { renderReviewMarkdown };
