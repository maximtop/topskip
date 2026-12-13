/**
 * @file Handles caption payloads sent from the watch content script and
 * forwards valid transcripts into the promo analysis pipeline.
 */

import { PROMO_DETECTION_STATUS } from '@topskip/common/promo-types';

import { logTranscriptForDeveloper } from '@/background/captions/log-transcript-dev';
import { DebugLog } from '@/background/debug-log/debug-log';
import { PromoAnalysis } from '@/background/messaging/promo-analysis';
import { PromoDetectionStore } from '@/background/promo-detection-store';
import { PrefsSyncStorage } from '@/background/storage/prefs-sync';
import { ANALYSIS_MODE, LOG_PREFIX_CAPTIONS } from '@/shared/constants';
import { DEBUG_LOG_EVENT } from '@/shared/debug-log-events';
import {
    CAPTION_CAPTURE_FAILURE_REASON,
    PROMO_DETECTION_SOURCE,
    type CaptionCaptureFailureReason,
    type CaptionsFromContentAck,
    type CaptionsFromContentPayload,
} from '@/shared/messages';

import type { Runtime } from 'webextension-polyfill/namespaces/runtime';

const EXPECTED_CAPTION_FAILURE_REASONS: ReadonlySet<CaptionCaptureFailureReason> = new Set([
    CAPTION_CAPTURE_FAILURE_REASON.PlayerNotReady,
    CAPTION_CAPTURE_FAILURE_REASON.CaptureTimeout,
    CAPTION_CAPTURE_FAILURE_REASON.CaptionsUnavailable,
]);

/**
 * Caption payloads from the watch content script → promo pipeline; static API
 * only.
 */
export class CaptionRuntimeMessages {
    /**
     * Handles a captions payload from the watch content script, forwarding it
     * to the promo analysis pipeline when the transcript is valid.
     *
     * @param payload - Typed captions payload narrowed by the router.
     * @param sender - Message sender (tab id required for promo analysis).
     *
     * @returns Ack promise.
     */
    static async handle(
        payload: CaptionsFromContentPayload,
        sender: Runtime.MessageSender,
    ): Promise<CaptionsFromContentAck> {
        if (!payload.ok) {
            const expectedFailure = payload.reason !== undefined
                && EXPECTED_CAPTION_FAILURE_REASONS.has(payload.reason);
            const log = expectedFailure ? console.warn : console.error;
            // Stable picklist reason only — payload.error can embed a signed
            // caption URL or raw stack.
            log(LOG_PREFIX_CAPTIONS, payload.reason ?? 'unknown');
            DebugLog.record(
                DEBUG_LOG_EVENT.CaptureFailed,
                { reason: payload.reason ?? 'unknown' },
                { tab: sender.tab?.id },
            );
            if (payload.reason === CAPTION_CAPTURE_FAILURE_REASON.StaleVideo) {
                return { ok: true };
            }
        }

        await PrefsSyncStorage.ready();
        const prefs = await PrefsSyncStorage.load();
        if (!prefs.enabled || prefs.analysisMode !== ANALYSIS_MODE.Byok) {
            return { ok: true };
        }

        if (!payload.ok) {
            const tabId = sender.tab?.id;
            if (tabId !== undefined) {
                await PromoDetectionStore.set(tabId, {
                    videoId: payload.videoId,
                    source: PROMO_DETECTION_SOURCE.LocalProvider,
                    status: PROMO_DETECTION_STATUS.Error,
                    ...(payload.reason !== undefined ? { captureFailureReason: payload.reason } : {}),
                });
            }
            return { ok: true };
        }

        if (TOPSKIP_INCLUDE_DEV_LOCAL) {
            logTranscriptForDeveloper(
                payload.videoId,
                payload.languageCode,
                payload.segments,
            );
        }
        PromoAnalysis.onCaptionsReady(sender, payload);
        return { ok: true };
    }
}
