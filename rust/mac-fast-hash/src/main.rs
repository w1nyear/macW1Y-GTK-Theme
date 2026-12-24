use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::env;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

fn dir_hash(root: &Path) -> Result<String, String> {
    if !root.is_dir() {
        return Err(format!("Not a directory: {}", root.display()));
    }

    let mut hasher = Sha256::new();
    let update_field = |h: &mut Sha256, val: &[u8]| {
        h.update((val.len() as u64).to_be_bytes());
        h.update(val);
    };

    fn walk_dir(
        root: &Path,
        dir: &Path,
        hasher: &mut Sha256,
        update_field: &dyn Fn(&mut Sha256, &[u8]),
    ) -> Result<(), String> {
        let mut subdirs = Vec::new();
        let mut entries_to_hash = Vec::new();

        let rd = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        for ent in rd {
            let ent = ent.map_err(|e| format!("{}: {e}", dir.display()))?;
            let name = ent.file_name();
            let path = ent.path();
            let meta = fs::symlink_metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            if meta.file_type().is_symlink() {
                entries_to_hash.push((name, path, true));
            } else if meta.is_dir() {
                subdirs.push((name, path));
            } else {
                entries_to_hash.push((name, path, false));
            }
        }

        subdirs.sort_by(|a, b| a.0.cmp(&b.0));
        entries_to_hash.sort_by(|a, b| a.0.cmp(&b.0));

        for (_name, path, is_link) in entries_to_hash {
            let rel = path.strip_prefix(root).map_err(|e| e.to_string())?;
            if rel == Path::new("schemas/gschemas.compiled") {
                continue;
            }
            let rel_str = rel.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/");
            update_field(hasher, rel_str.as_bytes());
            if is_link {
                update_field(hasher, b"symlink");
                let target = fs::read_link(&path).map_err(|e| format!("{}: {e}", path.display()))?;
                update_field(hasher, target.as_os_str().as_bytes());
            } else {
                update_field(hasher, b"file");
                let data = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
                update_field(hasher, &data);
            }
        }

        for (_name, subdir) in subdirs {
            walk_dir(root, &subdir, hasher, update_field)?;
        }
        Ok(())
    }

    walk_dir(root, root, &mut hasher, &update_field)?;
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn verify_lock(lock_path: &Path, user_ext_dir: &Path) -> Result<Vec<String>, String> {
    let raw = fs::read_to_string(lock_path).map_err(|e| format!("{}: {e}", lock_path.display()))?;
    let doc: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let algo = doc
        .get("_meta")
        .and_then(|m| m.get("hash_algorithm"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if algo != "sha256-tree-v2" {
        return Err(format!("Unsupported hash_algorithm: {algo}"));
    }

    let exts = doc
        .get("extensions")
        .and_then(|v| v.as_object())
        .ok_or("Missing extensions object")?;

    let items: Vec<(&String, &serde_json::Value)> = exts.iter().collect();
    let sys_ext_dir = Path::new("/usr/share/gnome-shell/extensions");
    let errors: Vec<String> = items
        .par_iter()
        .filter_map(|(uuid, info)| {
            let mut ext_path = user_ext_dir.join(uuid.as_str());
            if !ext_path.exists() {
                ext_path = sys_ext_dir.join(uuid.as_str());
            }
            if !ext_path.exists() {
                return Some(format!("{uuid}: directory missing from system!"));
            }
            for req in ["metadata.json", "extension.js"] {
                if !ext_path.join(req).is_file() {
                    return Some(format!("{uuid}: missing {req}"));
                }
            }
            let expected = info.get("sha256").and_then(|v| v.as_str()).unwrap_or("");
            if expected.is_empty() {
                return None;
            }
            match dir_hash(&ext_path) {
                Ok(actual) if actual == expected => None,
                Ok(actual) => Some(format!(
                    "{uuid}: integrity hash mismatch (expected {}, got {})",
                    &expected[..8.min(expected.len())],
                    &actual[..8.min(actual.len())]
                )),
                Err(e) => Some(format!("{uuid}: hash error: {e}")),
            }
        })
        .collect();

    Ok(errors)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() >= 3 && args[1] == "tree" {
        match dir_hash(Path::new(&args[2])) {
            Ok(h) => println!("{h}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
    } else if args.len() >= 4 && args[1] == "verify" {
        match verify_lock(Path::new(&args[2]), Path::new(&args[3])) {
            Ok(errs) if errs.is_empty() => {
                println!("VERIFICATION SUCCESS: All managed extensions match pinned lock hashes.");
            }
            Ok(errs) => {
                eprintln!("VERIFICATION FAILED:");
                for err in errs {
                    eprintln!(" - {err}");
                }
                std::process::exit(1);
            }
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
    } else {
        eprintln!("Usage: mac-fast-hash [tree <dir> | verify <extensions.lock.json> <user_ext_dir>]");
        std::process::exit(2);
    }
}
