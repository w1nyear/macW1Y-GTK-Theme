// Wire format from LibrePods linux/rust (see NOTICE).
use zeroize::Zeroizing;

pub const REQUEST: &[u8] = &[4, 0, 4, 0, 0x30, 0, 1 | 4, 0];
use aes::{
    Aes128,
    cipher::{Array, BlockCipherDecrypt, BlockCipherEncrypt, KeyInit},
};
use bluer::Address;

pub struct Reading {
    pub levels: [Option<(u8, bool)>; 3],
    pub free: bool,
    pub lid_open: bool,
}

// Apple manufacturer data can contain several records. The upper three
// length bits are flags (LibrePods #859, 6486178). Require an unambiguous,
// complete encrypted record before letting it drive proximity actions.
fn paired_record(mut data: &[u8]) -> Option<&[u8]> {
    let mut found = None;
    while !data.is_empty() {
        let [kind, size, rest @ ..] = data else {
            return None;
        };
        let (payload, tail) = rest.split_at_checked(usize::from(size & 0x1f))?;
        if *kind == 7 && payload.first() == Some(&1) {
            if found.is_some() || payload.len() != 25 {
                return None;
            }
            found = Some(payload);
        }
        data = tail;
    }
    found
}

impl Keys {
    // Bluetooth ah uses the IRK in little-endian order. BlueZ displays prand first.
    pub fn resolves(&self, addr: Address) -> bool {
        if addr[0] & 0xc0 != 0x40 {
            return false;
        }
        let mut irk = Zeroizing::new([0; 16]);
        irk.copy_from_slice(&self.0[..16]);
        irk.reverse();
        let mut block = Array::default();
        block[13..].copy_from_slice(&addr[..3]);
        Aes128::new((&*irk).into()).encrypt_block(&mut block);
        block[13..] == addr[3..]
    }

    pub fn read(&self, addr: Address, data: &[u8]) -> Option<Reading> {
        let [1, _, _, flags, _, _, lid, _, state, ciphertext @ ..] = paired_record(data)? else {
            return None;
        };
        if !self.resolves(addr) {
            return None;
        }
        let mut block = Array::try_from(ciphertext).ok()?;
        Aes128::new_from_slice(&self.0[16..])
            .ok()?
            .decrypt_block(&mut block);
        let mut levels = [None; 3];
        for (battery, &raw) in levels.iter_mut().zip(&block[1..4]) {
            if raw == 0xff {
                continue;
            }
            let level = raw & 0x7f;
            if level > 100 {
                return None;
            }
            *battery = Some((level, raw & 0x80 != 0));
        }
        if flags & 0x20 == 0 {
            levels.swap(0, 1)
        }
        levels.iter().any(Option::is_some).then_some(Reading {
            levels,
            free: *state == 0,
            // LibrePods BLEManager, manufacturer payload without company ID.
            lid_open: lid & 0x08 == 0,
        })
    }
}

#[derive(PartialEq)]
pub struct Keys(Zeroizing<[u8; 32]>);

impl Keys {
    pub fn from_response(frame: &[u8]) -> Option<Self> {
        let [4, 0, 4, 0, 0x31, 0, 2, first, 0, 16, 0, rest @ ..] = frame else {
            return None;
        };
        let (one, more) = rest.split_at_checked(16)?;
        let [second, 0, 16, 0, two @ ..] = more else {
            return None;
        };
        let (irk, enc) = match (first, second) {
            (1, 4) => (one, two),
            (4, 1) => (two, one),
            _ => return None,
        };
        if two.len() != 16 {
            return None;
        }
        let mut bytes = Zeroizing::new([0; 32]);
        bytes[..16].copy_from_slice(irk);
        bytes[16..].copy_from_slice(enc);
        Self::checked(bytes)
    }
    pub fn bytes(&self) -> &[u8] {
        &self.0[..]
    }
    pub fn checked(bytes: Zeroizing<[u8; 32]>) -> Option<Self> {
        let (irk, enc) = bytes.split_at(16);
        (irk != [0; 16] && enc != [0; 16] && irk != enc).then_some(Self(bytes))
    }
}
#[cfg(test)]
pub(super) mod tests {
    use super::*;
    pub(crate) fn response() -> Vec<u8> {
        let mut frame = vec![4, 0, 4, 0, 0x31, 0, 2, 1, 0, 16, 0];
        frame.extend(1..=16);
        frame.extend([4, 0, 16, 0]);
        frame.extend(17..=32);
        frame
    }
    #[test]
    fn request_and_accept_only_a_complete_distinct_key_pair() {
        assert_eq!(REQUEST, [4, 0, 4, 0, 0x30, 0, 5, 0]);
        let mut frame = response();
        assert!(Keys::from_response(&frame).is_some());
        for len in 0..frame.len() {
            assert!(Keys::from_response(&frame[..len]).is_none());
        }
        for (index, bad) in [(6, 1), (7, 4), (9, 17), (10, 1), (27, 1), (29, 15)] {
            let mut corrupted = frame.clone();
            corrupted[index] = bad;
            assert!(Keys::from_response(&corrupted).is_none());
        }
        frame[11..27].fill(0);
        assert!(Keys::from_response(&frame).is_none());
    }

    fn paired_advertisement() -> (Keys, Address, [u8; 27]) {
        // Independent AES-128-ECB vector produced with OpenSSL using increasing bytes.
        let keys = Keys::from_response(&response()).unwrap();
        let addr = bluer::Address([0x51, 0x52, 0x53, 0x6b, 0xec, 0x81]);
        let data = [
            7, 25, 1, 0x14, 0x20, 0x20, 0, 0, 0, 0, 0, 0xb6, 0xb9, 0xb5, 0xd9, 0xf7, 0x99, 0x1c,
            0x9b, 0x29, 0xb0, 0x6d, 0x3d, 0x77, 0x76, 0xf4, 0x1b,
        ];
        (keys, addr, data)
    }

    fn assert_paired_reading(keys: &Keys, addr: Address, data: &[u8]) {
        let reading = keys.read(addr, data).unwrap();
        assert_eq!(reading.levels, [Some((47, false)), Some((90, true)), None]);
        assert!(reading.free && reading.lid_open);
        let mut unknown = addr;
        unknown[3] ^= 1;
        assert!(keys.read(unknown, data).is_none());
    }

    #[test]
    fn paired_battery_record_can_have_flags_and_neighbors() {
        let (keys, addr, mut packet) = paired_advertisement();
        for flags in (0..=0xe0).step_by(32) {
            packet[1] = 25 | flags;
            assert_paired_reading(&keys, addr, &packet);
            let records = [&[16, 1, 0][..], &packet, &[15, 0]].concat();
            assert_paired_reading(&keys, addr, &records);
        }
        for malformed in [
            [&[16, 27][..], &packet].concat(),
            [&packet[..], &[15, 1]].concat(),
            [&packet[..], &packet].concat(),
        ] {
            assert!(keys.read(addr, &malformed).is_none());
        }
    }

    #[test]
    fn only_a_paired_frame_at_a_resolving_address_yields_valid_levels() {
        let (keys, addr, mut data) = paired_advertisement();
        assert_paired_reading(&keys, addr, &data);
        data[8] = 0xff;
        assert!(!keys.read(addr, &data).unwrap().lid_open);
        data[8] = 0xf7;
        assert!(keys.read(addr, &data).unwrap().lid_open);
        assert!(keys.read(addr, &data[..26]).is_none());
        data[5] = 0;
        data[10] = 4;
        let flipped = keys.read(addr, &data).unwrap();
        assert_eq!(flipped.levels, [Some((90, true)), Some((47, false)), None]);
        assert!(!flipped.free);
        data[2] = 0;
        assert!(keys.read(addr, &data).is_none());
        data[2] = 1;
        data[11..].copy_from_slice(&[
            0xaf, 0x11, 0x32, 0xd9, 0x3f, 0x86, 0x4e, 0x7a, 0x44, 0x58, 0x14, 0x3b, 0x51, 0x28,
            0xbb, 0x79,
        ]);
        assert!(keys.read(addr, &data).is_none());
    }
}
