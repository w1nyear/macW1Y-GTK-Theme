// SPDX-License-Identifier: AGPL-3.0-only
fn text(body: &mut Vec<u8>, value: &str) {
    assert!(value.len() <= 32);
    body.push(0x40 + value.len() as u8);
    body.extend_from_slice(value.as_bytes());
}

// Only a source report identifying this host can relay local play/pause.
pub(crate) fn local_playing(ours: bool, status: u8) -> Option<bool> {
    match status {
        0 if ours => Some(false),
        2 if ours => Some(true),
        _ => None,
    }
}

// Diagnostic A/B: defer local play, but never suppress a confirmed local idle.
pub(crate) fn allow_local_relay(active: bool, elapsed: std::time::Duration) -> bool {
    !active || elapsed >= std::time::Duration::from_secs(12)
}

pub(crate) fn relay(local: &str, peer: [u8; 6], playing: Option<bool>) -> Vec<u8> {
    let mut frame = vec![4,0,4,0,16,0];
    frame.extend(peer.into_iter().rev());
    frame.extend([0,0,1,0xe5]);
    if let Some(active) = playing {
        text(&mut frame, "playingApp");
        text(&mut frame, if active {"Linux Media"} else {"Unknown"});
        text(&mut frame, "hostStreamingState");
        text(&mut frame, if active {"YES"} else {"NO"});
    } else {
        text(&mut frame, "idleTime");
        frame.extend([0x30,0]);
        text(&mut frame, "newTipi");
        frame.push(1);
    }
    text(&mut frame, "btAddress");
    text(&mut frame, local);
    text(&mut frame, "btName");
    text(&mut frame, "Fedora");
    if let Some(active) = playing {
        text(&mut frame, "otherDeviceAudioCategory");
        if active {frame.extend([0x31,45,1]);} else {frame.extend([0x30,100]);}
    } else {
        text(&mut frame, "nearbyAudioScore");
        frame.extend([0x30,6]);
    }
    let size = (frame.len()-14) as u16;
    frame[12..14].copy_from_slice(&size.to_le_bytes());
    frame
}

pub(crate) fn priority(local:[u8;6],peer:[u8;6],playing:bool) -> Vec<u8> {
    let mut frame = vec![4,0,4,0,0x14,0,2];
    let addresses = if playing { [local,peer] } else { [peer,local] };
    for addr in addresses { frame.extend(addr.into_iter().rev()); }
    frame
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_first() {
        assert_eq!(priority([1,2,3,4,5,6],[7,8,9,10,11,12],false),
                   [4,0,4,0,20,0,2,12,11,10,9,8,7,6,5,4,3,2,1]);
    }

    #[test]
    fn relay_only_for_local_playback_reports() {
        assert_eq!(local_playing(true, 0), Some(false));
        assert_eq!(local_playing(true, 2), Some(true));
        assert_eq!(local_playing(false, 0), None);
        assert_eq!(local_playing(false, 2), None);
        for status in [1, 3, 0xff] {
            assert_eq!(local_playing(true, status), None);
            assert_eq!(local_playing(false, status), None);
        }

        let paused = local_playing(true, 0).expect("local pause is a confirmed state");
        let frame = relay("01:02:03:04:05:06", [7,8,9,10,11,12], Some(paused));
        assert_eq!(&frame[..6], &[4,0,4,0,0x10,0]);
        let field = b"\x52hostStreamingState\x42NO";
        assert!(frame.windows(field.len()).any(|w| w == field));
        assert!(frame.ends_with(&[0x30,100]));
        assert!(!frame.windows(b"newTipi".len()).any(|w| w == b"newTipi"));
    }

    #[test]
    fn local_relay_play_delay_boundary() {
        use std::time::Duration;
        for (elapsed, play_allowed) in [
            (Duration::ZERO, false),
            (Duration::new(11, 999_999_999), false),
            (Duration::from_secs(12), true),
            (Duration::new(12, 1), true),
        ] {
            assert_eq!(allow_local_relay(true, elapsed), play_allowed);
            assert!(allow_local_relay(false, elapsed));
        }
    }

    #[test]
    fn relay_frames() {
        let local = "01:02:03:04:05:06";
        for state in [None, Some(true), Some(false)] {
            let frame = relay(local,[7,8,9,10,11,12],state);
            assert_eq!(frame[..12], [4,0,4,0,16,0,12,11,10,9,8,7]);
            assert_eq!(frame[14..16], [1,0xe5]);
            assert_eq!(usize::from(u16::from_le_bytes([frame[12],frame[13]])),frame.len()-14);
            assert!(frame.ends_with(match state {
                None => &[0x30,6][..],
                Some(true) => &[0x31,45,1][..],
                Some(false) => &[0x30,100][..],
            }));
        }
    }
}
