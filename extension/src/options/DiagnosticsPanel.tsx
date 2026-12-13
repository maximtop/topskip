/**
 * @file Local logging controls, status and bounded preview.
 */

import {
    DIAGNOSTICS_PHASE,
    canExportDebugLog,
    canToggleDebugLogging,
    type DiagnosticsPhase,
} from '@/options/diagnostics-state';
import { DEBUG_LOG_CAP_BYTES } from '@/shared/debug-log-constants';
import { formatBinarySize } from '@/shared/debug-log-format';
import { translator } from '@/shared/i18n/translator';

import type {
    DebugLogDroppedCounters,
    DebugLogStatusPayload,
} from '@/shared/messages';
import type { ReactElement } from 'react';

/**
 * Outcome of the last toggle, copy or download action. The panel maps each
 * outcome to localized copy so raw runtime errors never reach the DOM.
 */
export type DiagnosticsFeedback = | 'copied'
    | 'copy_failed'
    | 'download_started'
    | 'toggle_failed'
    | 'export_failed';

/**
 * Most recent part of the bundle, shown read-only; `shownBytes < totalBytes`
 * marks a truncated tail.
 */
export interface DiagnosticsPreview {
    /**
     * Read-only tail of the diagnostic export.
     */
    text: string;

    /**
     * Bytes visible in the preview.
     */
    shownBytes: number;

    /**
     * Bytes the full export would contain.
     */
    totalBytes: number;
}

/**
 * Everything the container resolved for the section; the panel only renders.
 * `status` is the last validated background read (kept while unavailable so
 * a transient failure does not visually flip the switch).
 */
export interface DiagnosticsPanelState {
    /**
     * Determines which status message to show.
     */
    phase: DiagnosticsPhase;

    /**
     * Last known switch state, retained across failed reads.
     */
    status: DebugLogStatusPayload | null;

    /**
     * Most recent log tail, if available.
     */
    preview: DiagnosticsPreview | null;

    /**
     * Outcome of the latest action, cleared when idle.
     */
    feedback: DiagnosticsFeedback | null;

    /**
     * Prevents overlapping log operations.
     */
    busy: boolean;
}

/**
 * Diagnostics section inputs supplied by the options container.
 */
export interface DiagnosticsPanelProps {
    /**
     * Snapshot owned by the diagnostics container.
     */
    state: DiagnosticsPanelState;
    onToggle(enabled: boolean): void;
    onCopy(): void;
    onDownload(): void;
    onRetry(): void;
}

const PREVIEW_ROWS = 14;

/**
 * Card heading id that names the Debug logging switch.
 */
const SWITCH_LABEL_ID = 'ts-debug-log-switch-label';

/**
 * Safe outcome-to-copy mapping; `null` while idle.
 *
 * @param feedback - Last action outcome.
 *
 * @returns Localized feedback text and whether it reports a failure.
 */
function getDiagnosticsFeedback(
    feedback: DiagnosticsFeedback | null,
): { message: string; error: boolean } | null {
    switch (feedback) {
        case 'copied':
            return {
                message: translator.getMessage('options_diagnostics_copied'),
                error: false,
            };
        case 'download_started':
            return {
                message: translator.getMessage(
                    'options_diagnostics_download_started',
                ),
                error: false,
            };
        case 'copy_failed':
            return {
                message: translator.getMessage(
                    'options_diagnostics_copy_failed',
                ),
                error: true,
            };
        case 'export_failed':
            return {
                message: translator.getMessage(
                    'options_diagnostics_export_failed',
                ),
                error: true,
            };
        case 'toggle_failed':
            return {
                message: translator.getMessage(
                    'options_diagnostics_toggle_failed',
                ),
                error: true,
            };
        default:
            return null;
    }
}

/**
 * Background timestamps are epoch milliseconds; the section shows them in the
 * reader's locale (the exported bundle keeps UTC).
 *
 * @param ms - Epoch milliseconds, or `null` when unknown.
 *
 * @returns Local date-time text, or `''` when unknown.
 */
function formatLocalTime(ms: number | null): string {
    return ms === null ? '' : new Date(ms).toLocaleString();
}

/**
 * Total of all dropped-event reasons for the one-line counter.
 *
 * @param dropped - Per-reason counters.
 *
 * @returns Sum of the counters.
 */
function countDropped(dropped: DebugLogDroppedCounters): number {
    return (
        dropped.incognito
        + dropped.coalesced
        + dropped.ceiling
        + dropped.unreachable
        + dropped.lost
    );
}

/**
 * One localized line describing the switch and store for the current phase.
 *
 * @param phase - Current phase.
 * @param status - Last status, when known.
 *
 * @returns Localized status line.
 *
 * @throws {Error} When a new diagnostics phase has no status message.
 */
function getStatusLine(
    phase: DiagnosticsPhase,
    status: DebugLogStatusPayload | null,
): string {
    switch (phase) {
        case DIAGNOSTICS_PHASE.Loading:
            return translator.getMessage('options_diagnostics_state_loading');
        case DIAGNOSTICS_PHASE.Unavailable:
            return translator.getMessage(
                'options_diagnostics_state_unavailable',
            );
        case DIAGNOSTICS_PHASE.OffEmpty:
            return translator.getMessage(
                'options_diagnostics_state_off_empty',
            );
        case DIAGNOSTICS_PHASE.On:
            return translator.getMessage('options_diagnostics_state_on', {
                since: formatLocalTime(status?.enabledAtMs ?? null),
            });
        case DIAGNOSTICS_PHASE.OffStored:
            return translator.getMessage(
                'options_diagnostics_state_off_stored',
                {
                    count: String(status?.eventCount ?? 0),
                    size: formatBinarySize(status?.sizeBytes ?? 0),
                    time: formatLocalTime(status?.disabledAtMs ?? null),
                },
            );
        default:
            throw new Error('Unhandled diagnostics phase.');
    }
}

/**
 * Live counters shown while a log is stored (incognito drops included so the
 * exclusion is visible to the user).
 *
 * @param props - Status to render.
 * @param props.status - Last validated counters and timestamps.
 *
 * @returns Counter line.
 */
function DiagnosticsCounters(props: {
    status: DebugLogStatusPayload;
}): ReactElement {
    const { status } = props;
    return (
        <div className="ts-log-summary">
            <span>
                {translator.getMessage('options_diagnostics_counter_events', {
                    count: String(status.eventCount),
                })}
            </span>
            <span>
                {translator.getMessage('options_diagnostics_counter_size', {
                    size: formatBinarySize(status.sizeBytes),
                    cap: formatBinarySize(status.capBytes),
                })}
            </span>
            <span>
                {translator.getMessage('options_diagnostics_counter_evicted', {
                    count: String(status.evictedCount),
                })}
            </span>
            <span>
                {translator.getMessage('options_diagnostics_counter_dropped', {
                    count: String(countDropped(status.dropped)),
                    incognito: String(status.dropped.incognito),
                    coalesced: String(status.dropped.coalesced),
                    ceiling: String(status.dropped.ceiling),
                    unreachable: String(status.dropped.unreachable),
                    lost: String(status.dropped.lost),
                })}
            </span>
        </div>
    );
}

/**
 * Read-only, left-to-right monospace tail that scrolls inside its own box so
 * the page never scrolls horizontally; a note says when it is a tail.
 *
 * @param props - Preview to render.
 * @param props.preview - Bounded tail with the size of the full bundle.
 *
 * @returns Preview block.
 */
function DiagnosticsPreviewBlock(props: {
    preview: DiagnosticsPreview;
}): ReactElement {
    const { preview } = props;
    const truncated = preview.shownBytes < preview.totalBytes;
    return (
        <>
            {truncated ? (
                <p className="ts-hint">
                    {translator.getMessage(
                        'options_diagnostics_preview_truncated',
                        {
                            shown: formatBinarySize(preview.shownBytes),
                            total: formatBinarySize(preview.totalBytes),
                        },
                    )}
                </p>
            ) : null}
            <textarea
                className="ts-log-pre"
                data-testid="options-debug-log-preview"
                aria-label={translator.getMessage(
                    'options_diagnostics_preview_aria',
                )}
                value={preview.text}
                readOnly
                dir="ltr"
                wrap="off"
                spellCheck={false}
                rows={PREVIEW_ROWS}
            />
        </>
    );
}

/**
 * Diagnostics section in the two cards of the design: the Debug logging
 * switch with its privacy, storage and sharing copy (visible in every
 * phase), then the log preview with its limit, counters, empty state and the
 * Copy/Download exports. Purely presentational; the container owns reads,
 * writes and feedback.
 *
 * @param props - Resolved state plus action callbacks.
 *
 * @returns Localized Diagnostics section.
 */
export function DiagnosticsPanel(props: DiagnosticsPanelProps): ReactElement {
    const {

        phase,
        status,
        preview,
        feedback,
        busy,
    } = props.state;
    const capLabel = formatBinarySize(status?.capBytes ?? DEBUG_LOG_CAP_BYTES);
    const switchDisabled = busy || !canToggleDebugLogging(phase);
    const exportDisabled = busy || !canExportDebugLog(phase);
    const feedbackView = getDiagnosticsFeedback(feedback);
    const statusLine = getStatusLine(phase, status);
    const hasLog = canExportDebugLog(phase);

    return (
        <div className="ts-section-stack" data-testid="options-diagnostics-section">
            <section className="ts-card">
                <div className="ts-toggle-row">
                    <div className="ts-toggle-text">
                        <h2 id={SWITCH_LABEL_ID}>
                            {translator.getMessage(
                                'options_diagnostics_switch_label',
                            )}
                        </h2>
                        {phase === DIAGNOSTICS_PHASE.Unavailable ? null : (
                            <p
                                role="status"
                                data-testid="options-debug-log-status"
                            >
                                {statusLine}
                            </p>
                        )}
                    </div>
                    <button
                        type="button"
                        role="switch"
                        className="ts-switch"
                        data-testid="options-debug-log-switch"
                        aria-labelledby={SWITCH_LABEL_ID}
                        aria-checked={status?.enabled === true}
                        disabled={switchDisabled}
                        onClick={() => {
                            props.onToggle(status?.enabled !== true);
                        }}
                    >
                        <span className="ts-switch-track" aria-hidden="true" />
                    </button>
                </div>
                {phase === DIAGNOSTICS_PHASE.Unavailable ? (
                    <div className="ts-inline-error">
                        <p role="alert" data-testid="options-debug-log-status">
                            {statusLine}
                        </p>
                        <button
                            type="button"
                            className="ts-btn ts-btn-secondary"
                            onClick={() => {
                                props.onRetry();
                            }}
                        >
                            {translator.getMessage(
                                'options_diagnostics_retry_button',
                            )}
                        </button>
                    </div>
                ) : null}
                <div className="ts-card-notes">
                    <p>{translator.getMessage('options_diagnostics_notice')}</p>
                    <p>
                        {translator.getMessage(
                            'options_diagnostics_storage_note',
                            { cap: capLabel },
                        )}
                    </p>
                    <p>{translator.getMessage('options_diagnostics_sharing')}</p>
                    {phase === DIAGNOSTICS_PHASE.OffStored ? (
                        <p>
                            {translator.getMessage(
                                'options_diagnostics_restart_note',
                            )}
                        </p>
                    ) : null}
                </div>
            </section>
            <section className="ts-card" data-testid="options-diagnostics-log">
                <div className="ts-row-between">
                    <h2>
                        {translator.getMessage(
                            'options_diagnostics_preview_heading',
                        )}
                    </h2>
                    <span className="ts-meta">
                        {translator.getMessage('options_diagnostics_limit', {
                            cap: capLabel,
                        })}
                    </span>
                </div>
                {status !== null && hasLog ? (
                    <DiagnosticsCounters status={status} />
                ) : null}
                {preview !== null && hasLog ? (
                    <DiagnosticsPreviewBlock preview={preview} />
                ) : (
                    <div className="ts-log-empty">
                        <strong>
                            {translator.getMessage(
                                'options_diagnostics_empty_title',
                            )}
                        </strong>
                        <p>
                            {translator.getMessage(
                                'options_diagnostics_empty_hint',
                            )}
                        </p>
                    </div>
                )}
                <div className="ts-button-row">
                    <button
                        type="button"
                        className="ts-btn ts-btn-secondary"
                        data-testid="options-debug-log-copy"
                        disabled={exportDisabled}
                        onClick={() => {
                            props.onCopy();
                        }}
                    >
                        {translator.getMessage(
                            'options_diagnostics_copy_button',
                        )}
                    </button>
                    <button
                        type="button"
                        className="ts-btn ts-btn-ghost"
                        data-testid="options-debug-log-download"
                        disabled={exportDisabled}
                        onClick={() => {
                            props.onDownload();
                        }}
                    >
                        {translator.getMessage(
                            'options_diagnostics_download_button',
                        )}
                    </button>
                </div>
                {feedbackView === null ? null : (
                    <p
                        className={
                            feedbackView.error
                                ? 'ts-feedback ts-feedback-error'
                                : 'ts-feedback'
                        }
                        role="status"
                        data-testid="options-debug-log-feedback"
                    >
                        {feedbackView.message}
                    </p>
                )}
            </section>
        </div>
    );
}
