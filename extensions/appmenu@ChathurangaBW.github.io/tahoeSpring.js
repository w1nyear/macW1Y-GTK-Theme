// SPDX-License-Identifier: GPL-3.0-or-later
// The springs of macOS 26, fitted to Apple's own 60 fps footage of Spotlight:
// response 0.21-0.34 s, damping 0.74-0.78. Each is given to Clutter as one
// Bezier curve (0.8 % off the footage), so no script runs while it moves.

import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';

const BOUNCY = [0.309, 0.348, 0.21, 1.224]; // damping 0.74, goes 3.6 % over
const SMOOTH = [0.245, 0.248, 0.155, 1.012]; // damping 1, never goes over

export const PANEL = {ms: 310, curve: BOUNCY};
export const LIST = {ms: 240, curve: BOUNCY};
// Notification Center on a recording of macOS 26, 2.6 px off over 520 px: it
// travels opaque, with a response of 0.29 s coming and 0.24 s going
const SLIDE = [0.253, 0.359, 0.11, 1.066];
export const SLIDE_IN = {ms: 395, curve: SLIDE};
export const SLIDE_OUT = {ms: 330, curve: SLIDE};
export const CALM = {ms: 360, curve: SMOOTH};

/**
 * actor.ease() along a spring: same parameters, without duration and mode.
 *
 * @param {Clutter.Actor} actor
 * @param {object} params properties to ease, delay, onComplete, onStopped
 * @param {object} spring PANEL, LIST, CALM, SLIDE_IN or SLIDE_OUT
 */
export function springTo(actor, params, spring = PANEL) {
    const [x1, y1, x2, y2] = spring.curve;
    const c1 = new Graphene.Point({x: x1, y: y1});
    const c2 = new Graphene.Point({x: x2, y: y2});
    actor.ease({...params, duration: spring.ms, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    for (const key of Object.keys(params)) {
        // null when nothing had to move or animations are off
        actor.get_transition(key.replaceAll('_', '-'))?.set_cubic_bezier_progress(c1, c2);
    }
}
