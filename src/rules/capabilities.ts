import {
  CAPABILITY_CONSTRAINT_IDS,
  RULE_IDS,
  type CapabilityConstraintId,
  type CapabilityEvidence,
  type CapabilityMatrix,
  type CapabilitySourceRef,
} from "./types.js";

interface MatrixDefinition {
  readonly constraintId: CapabilityConstraintId;
  readonly applicability: string;
  readonly defaultReason: string;
  readonly defaultSource: CapabilitySourceRef;
}

const MATRIX_DEFINITIONS: readonly MatrixDefinition[] = [
  {
    constraintId: "assetAllowlist",
    applicability: "Only as an explicit local task fact or adapter field; not a generic Passport restriction.",
    defaultReason: "No generic asset allowlist is established for the target version.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:assetAllowlist",
    },
  },
  {
    constraintId: "budget.perCallLimit",
    applicability: "Passport policy per-call cap when the target version is verified.",
    defaultReason: "No target-version evidence in this offline review proves runtime rejection.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:budget.perCallLimit",
    },
  },
  {
    constraintId: "budget.totalLimit",
    applicability: "Passport policy total cap when the target version is verified.",
    defaultReason: "No target-version evidence in this offline review proves runtime rejection.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:budget.totalLimit",
    },
  },
  {
    constraintId: "endpointScope",
    applicability: "Proposed endpoint allowlist; public descriptions conflict on enforcement.",
    defaultReason: "Endpoint-scope enforcement is unknown without target-version evidence.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:endpointScope",
    },
  },
  {
    constraintId: "paymentSource",
    applicability: "User-selected payment path and external Passport or account configuration.",
    defaultReason: "KASP cannot determine or block the payment source at runtime.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:paymentSource",
    },
  },
  {
    constraintId: "protocolField",
    applicability: "Protocol constraint only if a verified adapter exposes a field for the target version.",
    defaultReason: "No generic delegation protocol field is established.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:protocolField",
    },
  },
  {
    constraintId: "routingCost",
    applicability: "Separate service/routing cost input or an explicit local policy check.",
    defaultReason: "No runtime guarantee is established by the target-version baseline.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:routingCost",
    },
  },
  {
    constraintId: "taskSummary",
    applicability: "Descriptive context only; it is not machine-enforced intent.",
    defaultReason: "A task summary is explanatory text, not an enforcement rule.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:taskSummary",
    },
  },
  {
    constraintId: "ttl.seconds",
    applicability: "Passport policy TTL cap when the target version is verified.",
    defaultReason: "No target-version evidence in this offline review proves runtime rejection.",
    defaultSource: {
      sourceId: "capability-baseline",
      locator: "matrix:ttl.seconds",
    },
  },
];

const CONSTRAINT_CLASSES = new Set([
  "enforced",
  "recorded_only",
  "local_only",
  "unknown_for_version",
]);

function definitionFor(
  constraintId: CapabilityConstraintId,
): MatrixDefinition {
  const definition = MATRIX_DEFINITIONS.find(
    (candidate) => candidate.constraintId === constraintId,
  );
  if (definition === undefined) {
    throw new TypeError(`unknown capability constraint: ${constraintId}`);
  }
  return definition;
}

function validateEvidence(
  evidence: CapabilityEvidence,
  targetVersion: string,
): void {
  if (evidence.targetVersion !== targetVersion) {
    throw new TypeError(
      `capability evidence target ${evidence.targetVersion} does not match ${targetVersion}`,
    );
  }
  if (!CONSTRAINT_CLASSES.has(evidence.constraintClass)) {
    throw new TypeError("capability evidence has an unknown constraint class");
  }
  if (!CAPABILITY_CONSTRAINT_IDS.includes(evidence.constraintId)) {
    throw new TypeError("capability evidence has an unknown constraint");
  }
  if (
    evidence.constraintId === "taskSummary" &&
    evidence.constraintClass === "enforced"
  ) {
    throw new TypeError("taskSummary cannot be classified as enforced");
  }
  if (
    evidence.sourceRef.sourceId.length === 0 ||
    evidence.sourceRef.locator.length === 0 ||
    evidence.reason.length === 0
  ) {
    throw new TypeError("capability evidence requires a source, locator, and reason");
  }
}

function normalizedEvidence(
  targetVersion: string,
  evidence: readonly CapabilityEvidence[],
): Map<CapabilityConstraintId, CapabilityEvidence> {
  const byConstraint = new Map<
    CapabilityConstraintId,
    CapabilityEvidence
  >();
  for (const candidate of evidence ?? []) {
    validateEvidence(candidate, targetVersion);
    const existing = byConstraint.get(candidate.constraintId);
    if (
      existing !== undefined &&
      (existing.constraintClass !== candidate.constraintClass ||
        existing.reason !== candidate.reason ||
        existing.sourceRef.sourceId !== candidate.sourceRef.sourceId ||
        existing.sourceRef.locator !== candidate.sourceRef.locator)
    ) {
      throw new TypeError(
        `capability evidence conflicts for ${candidate.constraintId}`,
      );
    }
    byConstraint.set(candidate.constraintId, candidate);
  }
  return byConstraint;
}

/**
 * Builds the conservative capability matrix for one target version. Explicit
 * evidence is accepted only for that exact target version; without it, the
 * baseline defaults are unknown rather than inferred from other versions.
 */
export function constrainMatrix(
  targetVersion: string | undefined = undefined,
  evidence: readonly CapabilityEvidence[] | undefined = undefined,
): CapabilityMatrix {
  const normalizedTarget =
    targetVersion === undefined || targetVersion.length === 0
      ? "unknown"
      : targetVersion;
  if (evidence !== undefined && normalizedTarget === "unknown") {
    throw new TypeError("capability evidence requires a known targetVersion");
  }
  const byConstraint = normalizedEvidence(normalizedTarget, evidence ?? []);
  return Object.freeze({
    targetVersion: normalizedTarget,
    entries: Object.freeze(
      CAPABILITY_CONSTRAINT_IDS.map((constraintId) => {
        const definition = definitionFor(constraintId);
        const supplied = byConstraint.get(constraintId);
        const constraintClass = supplied?.constraintClass ?? "unknown_for_version";
        const ruleId =
          constraintClass === "enforced"
            ? RULE_IDS.capabilityEnforced
            : constraintClass === "recorded_only"
              ? RULE_IDS.capabilityRecordedOnly
              : constraintClass === "local_only"
                ? RULE_IDS.capabilityLocalOnly
                : RULE_IDS.capabilityUnknownForVersion;
        return Object.freeze({
          constraintId,
          targetVersion: normalizedTarget,
          constraintClass,
          ruleId,
          applicability: definition.applicability,
          reason: supplied?.reason ?? definition.defaultReason,
          sourceRef: Object.freeze({
            sourceId:
              supplied?.sourceRef.sourceId ?? definition.defaultSource.sourceId,
            locator:
              supplied?.sourceRef.locator ?? definition.defaultSource.locator,
          }),
          assessmentBasis:
            supplied === undefined
              ? ("conservative_default" as const)
              : ("explicit_input_not_runtime_verified" as const),
          kaspCanBlock: false as const,
        });
      }),
    ),
  });
}
