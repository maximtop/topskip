import { TestVideoElement } from './test-video-element';

/**
 * `TestVideoElement` with the readiness constants the caption bridge
 * reads off `HTMLMediaElement`.
 */
export class TestMediaElement extends TestVideoElement {
    static readonly HAVE_METADATA = 1;

    static readonly HAVE_CURRENT_DATA = 2;
}
