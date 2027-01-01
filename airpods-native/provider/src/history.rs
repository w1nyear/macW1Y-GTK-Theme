use anyhow::{Context, Result, ensure};
use plasmapods::{Device, Discharge};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::ErrorKind,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const LIMIT: usize = 48;
const INTERVAL: u64 = 180;

#[derive(Clone, Serialize, Deserialize)]
struct Sample {
    at: u64,
    levels: [Option<u8>; 3],
}

#[derive(Default, Serialize)]
pub struct View {
    samples: VecDeque<Sample>,
    consumption: [Option<u64>; 2],
    minutes: [Option<u64>; 2],
    unavailable: bool,
    #[serde(skip)]
    expiry: Option<std::time::Duration>,
}

impl View {
    pub async fn expired(&self) {
        if let Some(deadline) = self.expiry {
            let at = std::time::Duration::from_secs(now());
            tokio::time::sleep(deadline.saturating_sub(at)).await;
        } else {
            std::future::pending::<()>().await;
        }
    }
}

#[derive(Default)]
struct Log {
    samples: VecDeque<Sample>,
    discharge: Discharge,
    unavailable: bool,
}

impl Log {
    fn unavailable() -> Self {
        Self {
            unavailable: true,
            ..Self::default()
        }
    }
}

#[derive(Default)]
pub struct History(HashMap<String, Log>);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn directory() -> Result<PathBuf> {
    let root = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")));
    Ok(root
        .context("Battery history unavailable")?
        .join("plasmapods/history"))
}

fn path(key: &str) -> Result<PathBuf> {
    let address: bluer::Address = key.parse()?;
    Ok(directory()?.join(format!("{address}.json")))
}

fn load(key: &str) -> Result<VecDeque<Sample>> {
    let data = match fs::read(path(key)?) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(VecDeque::new()),
        result => result?,
    };
    let samples: VecDeque<Sample> = serde_json::from_slice(&data)?;
    ensure!(samples.len() <= LIMIT, "Battery history unavailable");
    let mut levels = samples.iter().flat_map(|sample| sample.levels).flatten();
    ensure!(
        levels.all(|level| level <= 100),
        "Battery history unavailable"
    );
    Ok(samples)
}

fn save(key: &str, samples: &VecDeque<Sample>) -> Result<()> {
    let file = path(key)?;
    let dir = file.parent().context("Battery history unavailable")?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut temp, samples)?;
    temp.as_file().sync_all()?;
    temp.persist(file)?;
    Ok(())
}

impl History {
    fn log(&mut self, key: &str, demo: bool) -> &mut Log {
        self.0.entry(key.to_owned()).or_insert_with(|| {
            let mut log = Log::default();
            if !demo {
                match load(key) {
                    Ok(samples) => log.samples = samples,
                    Err(_) => log.unavailable = true,
                }
            }
            log
        })
    }

    pub fn disconnect(&mut self) {
        for log in self.0.values_mut() {
            log.discharge = Discharge::default();
        }
    }

    pub fn record(&mut self, key: &str, device: &Device, demo: bool) -> Result<()> {
        self.log(key, demo)
            .discharge
            .record(device, std::time::Duration::from_secs(now()));
        self.snapshot(key, device.levels, demo)
    }

    pub fn snapshot(&mut self, key: &str, levels: [Option<u8>; 3], demo: bool) -> Result<()> {
        let log = self.log(key, demo);
        let at = now();
        if log.unavailable
            || levels == [None; 3]
            || log
                .samples
                .back()
                .is_some_and(|s| at.saturating_sub(s.at) < INTERVAL)
        {
            return Ok(());
        }
        let mut next = log.samples.clone();
        next.push_back(Sample { at, levels });
        if next.len() > LIMIT {
            next.pop_front();
        }
        if !demo && save(key, &next).is_err() {
            log.unavailable = true;
            anyhow::bail!("Battery history unavailable");
        }
        log.samples = next;
        Ok(())
    }

    pub fn view(&mut self, key: Option<&str>, enabled: bool, demo: bool) -> View {
        let Some(key) = key.filter(|_| enabled) else {
            let unavailable = key
                .and_then(|k| self.0.get(k))
                .is_some_and(|log| log.unavailable);
            return View {
                unavailable,
                ..View::default()
            };
        };
        let log = self.log(key, demo);
        let at = now();
        let estimates = [0, 1].map(|i| {
            log.discharge
                .estimate(i, std::time::Duration::from_secs(at))
        });
        View {
            samples: log.samples.clone(),
            consumption: estimates.map(|e| e.map(|(rate, _)| rate)),
            minutes: estimates.map(|e| e.map(|(_, minutes)| minutes)),
            unavailable: log.unavailable,
            expiry: log
                .discharge
                .next_expiry(std::time::Duration::from_secs(at)),
        }
    }

    pub fn erase_all(&mut self, demo: bool) -> Result<()> {
        if demo {
            self.0.clear();
            return Ok(());
        }
        self.erase_from(directory())
    }

    fn erase_from(&mut self, root: Result<PathBuf>) -> Result<()> {
        let mut failed = HashMap::new();
        let result = root.and_then(|dir| erase_files(&dir, &mut failed));
        if let Err(error) = result {
            // A directory error can leave any of the known files behind.
            for log in self.0.values_mut() {
                *log = Log::unavailable();
            }
            self.0.extend(failed);
            return Err(error).context("Battery history unavailable");
        }
        self.0 = failed;
        ensure!(self.0.is_empty(), "Battery history unavailable");
        Ok(())
    }

    pub fn clear(&mut self, key: &str, demo: bool) -> Result<()> {
        if !demo && remove_file(path(key)?).is_err() {
            self.0.insert(key.to_owned(), Log::unavailable());
            anyhow::bail!("Battery history unavailable");
        }
        self.0.remove(key);
        Ok(())
    }
}

fn remove_file(path: PathBuf) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn erase_files(dir: &std::path::Path, failed: &mut HashMap<String, Log>) -> Result<()> {
    let entries = match fs::read_dir(dir) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    for entry in entries {
        let path = entry?.path();
        let Some(address) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.parse::<bluer::Address>().ok())
        else {
            continue;
        };
        if path.extension().is_some_and(|ext| ext == "json") && remove_file(path).is_err() {
            failed.insert(address.to_string(), Log::unavailable());
        }
    }
    Ok(())
}

#[test]
fn erase_includes_unpaired_history_but_leaves_other_files() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let history = tmp.path().join("00:11:22:33:44:55.json");
    let other = tmp.path().join("other.json");
    fs::write(&history, "[]")?;
    fs::write(&other, "[]")?;
    let mut store = History::default();
    store.erase_from(Ok(tmp.path().to_owned()))?;
    store.erase_from(Ok(tmp.path().to_owned()))?;
    assert!(!history.exists() && other.exists());
    Ok(())
}

#[cfg(test)]
#[path = "../tests/common/history_changes.rs"]
mod changes;
