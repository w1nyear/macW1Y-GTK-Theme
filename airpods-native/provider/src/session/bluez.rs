use super::{App, Catalog, Duration, Pair, State, connection, timeout};
use anyhow::{Context, Result};

impl State {
    pub(super) fn update_pairs(&mut self, update: Result<Option<Vec<Pair>>>) -> bool {
        let pairs = match update {
            Ok(pairs) => pairs.unwrap_or_default(),
            Err(error) => {
                eprintln!("Could not refresh Bluetooth devices: {error}");
                return true;
            }
        };
        let active = |pair: &&Pair| Some(&pair.id) == self.current.as_ref();
        let Some(current) = pairs.iter().find(active).filter(|pair| pair.connected) else {
            return false;
        };
        // Preserve the name reported by AACP unless the Bluetooth alias changed.
        if self
            .pairs
            .iter()
            .find(active)
            .is_none_or(|old| old.name != current.name)
        {
            self.name.clone_from(&current.name);
        }
        self.pairs = pairs;
        true
    }
}

impl App<'_> {
    pub(super) async fn live(&mut self) -> Result<()> {
        loop {
            if let Err(e) = self.monitor_bluez().await {
                self.retry_bluez(e).await?;
            }
        }
    }

    // bluer reports changes to adapters and devices, but a daemon restart
    // can remove all of them without emitting any InterfacesRemoved signals.
    async fn monitor_bluez(&mut self) -> Result<()> {
        use futures_util::StreamExt;
        const BLUEZ: &str = "org.bluez";
        let system = timeout(Duration::from_secs(5), zbus::Connection::system()).await??;
        let dbus = zbus::fdo::DBusProxy::new(&system).await?;
        let mut owners = dbus
            .receive_name_owner_changed_with_args(&[(0, BLUEZ)])
            .await?;
        let session = timeout(Duration::from_secs(5), bluer::Session::new()).await??;
        let mut activate = true;
        loop {
            let available = dbus.name_has_owner(BLUEZ.try_into()?).await?;
            tokio::select! {
                change = owners.next() => {
                    self.bluez_changed().await?;
                    change.context("System bus closed")?;
                    activate = false;
                }
                result = async {
                    if !available {
                        return self.without_bluez(&session, activate).await;
                    }
                    self.watch(&session, &system).await
                } => return result,
            }
        }
    }

    pub(super) async fn retry_bluez(&mut self, error: anyhow::Error) -> Result<()> {
        eprintln!("BlueZ unavailable: {error}");
        self.reset("radio");
        self.publish()?;
        if let Ok(req) = timeout(Duration::from_secs(5), self.rx.recv()).await {
            self.idle(req.context("Bus closed")?).await;
        }
        Ok(())
    }

    async fn without_bluez(&mut self, session: &bluer::Session, mut activate: bool) -> Result<()> {
        self.reset("radio");
        loop {
            self.publish()?;
            if activate {
                // A discovery request lets D-Bus start BlueZ on startup or explicit Retry.
                let _ = timeout(Duration::from_secs(5), session.default_adapter()).await;
            }
            let req = self.rx.recv().await.context("Bus closed")?;
            activate = req.key == "refresh";
            self.idle(req).await;
        }
    }

    async fn watch(&mut self, session: &bluer::Session, system: &zbus::Connection) -> Result<()> {
        let mut catalog = Catalog::new(session);
        let mut retry = connection::LinkRetry::default();
        loop {
            #[cfg(feature = "lab-binding-readonly")]
            {
                self.lab_bluez_owner = crate::ipc::lab_binding_ipc::acquire_bluez_owner(system).await;
            }
            // Keep the Device1 subscription alive while a read is retried.
            // A BlueZ owner change still cancels this watch and clears the link.
            let device = match catalog.refresh().await {
                Ok(pairs) => self.select_link(pairs, &mut retry),
                Err(error) => {
                    self.retry_bluez_read(error, &mut retry).await?;
                    continue;
                }
            };
            if let Some(device) = device {
                retry.listen(system, &device).await;
                self.manage_link(device, &mut catalog, &mut retry).await?;
            } else {
                self.wait_for_change(catalog.changed(), &mut retry).await?;
            }
        }
    }

    pub(super) fn use_pairs(&mut self, pairs: Option<Vec<Pair>>) -> Option<bluer::Device> {
        let powered = pairs.is_some();
        self.state.pairs = pairs.unwrap_or_default();
        // Keep each app rule's manual override for the lifetime of its Bluetooth connection.
        if let Some(id) = &self.state.current {
            self.restore
                .inactive_triggers
                .insert(id.clone(), std::mem::take(&mut self.trigger));
        }
        self.restore.observe(&self.state.pairs);
        let preferred = self.restore.refreshing.as_ref().or(self.preferred.as_ref());
        let chosen = self
            .state
            .pairs
            .iter()
            .filter(|p| p.connected)
            .min_by_key(|p| Some(&p.id) != preferred)
            .or(match self.state.pairs.as_slice() {
                [one] => Some(one),
                _ => None,
            });
        let active = chosen.filter(|p| p.connected);
        let device = active.and_then(|pair| pair.device.clone());
        self.trigger = active
            .and_then(|pair| self.restore.inactive_triggers.remove(&pair.id))
            .unwrap_or_default();
        let current = chosen.map(|p| p.id.clone());
        if active.is_none() || current != self.state.current {
            self.state.session.rearm_alerts();
        }
        self.state.current = current;
        let name = chosen.map(|p| p.name.clone()).unwrap_or_default();
        let status = match (powered, self.state.pairs.len()) {
            (false, _) => "radio",
            (_, 0) => "unpaired",
            (_, 1) => "offline",
            _ => "multiple",
        };
        self.reset(status);
        self.state.name = name;
        self.apply_preferences();
        device
    }

    async fn manage_link(
        &mut self,
        device: bluer::Device,
        catalog: &mut Catalog<'_>,
        retry: &mut connection::LinkRetry,
    ) -> Result<()> {
        if retry.waiting() {
            self.reset("unavailable");
            return self.wait_for_change(catalog.changed(), retry).await;
        }
        self.reset("sync");
        self.state.name = self.pair(self.state.current.as_deref())?.name.clone();
        self.publish()?;
        match self.connected(device, catalog, retry).await {
            Ok(()) => {
                // The next catalog read decides whether this pair went away.
                self.reset("starting");
                self.publish()
            }
            Err(e) => {
                eprintln!("AACP session ended: {e}");
                retry.failed(self.state.session.status == "ready");
                self.reset("unavailable");
                self.wait_for_change(catalog.changed(), retry).await
            }
        }
    }
}
