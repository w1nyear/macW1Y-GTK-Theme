//! The offline fixture and the live stream use exactly the same framing.
use std::io::{self, Write};

pub const AUDIO: [u8; 8] = [4, 0, 4, 0, 0x58, 0, 1, 0];

pub fn units(packet: &[u8]) -> Option<Vec<&[u8]>> {
    if !packet.starts_with(&AUDIO) {
        return None;
    }
    let mut payload = packet.get(22..)?;
    let mut result = Vec::new();
    while !payload.is_empty() {
        let (_, record) = payload.split_at_checked(4)?; // device timestamp
        let (&len, rest) = record.split_first()?;
        let (unit, remaining) = rest.split_at_checked(len.into())?;
        if unit.is_empty() {
            return None;
        }
        result.push(unit);
        payload = remaining;
    }
    (!result.is_empty()).then_some(result)
}

// FLV audio tags carry raw AAC access units and an explicit AudioSpecificConfig.
fn tag(out: &mut impl Write, ms: u32, kind: u8, data: &[u8]) -> io::Result<()> {
    let size = data.len() as u32 + 2;
    out.write_all(&[8])?;
    out.write_all(&size.to_be_bytes()[1..])?;
    out.write_all(&ms.to_be_bytes()[1..])?;
    out.write_all(&[ms.to_be_bytes()[0], 0, 0, 0, 0xaf, kind])?;
    out.write_all(data)?;
    out.write_all(&(size + 11).to_be_bytes())
}

pub fn header(out: &mut impl Write) -> io::Result<()> {
    out.write_all(b"FLV\x01\x04\0\0\0\x09\0\0\0\0")?;
    tag(out, 0, 0, &[0xf8, 0xe6, 0x30, 0])
}

pub fn frame(out: &mut impl Write, index: u64, data: &[u8]) -> io::Result<()> {
    tag(out, (index * 15 / 2) as u32, 1, data)
}
