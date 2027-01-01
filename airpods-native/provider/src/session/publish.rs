use super::{App, Published, State, watch};
use anyhow::Result;

impl State {
    fn publish(&mut self, tx: &watch::Sender<Published>) -> Result<()> {
        self.modes = self.session.device.available_modes();
        self.cycle_mask = self.session.device.cycle_mask();
        let mut next = Published {
            json: serde_json::to_string(self)?,
            current: self.current.clone(),
            #[cfg(feature = "lab-binding-readonly")]
            lab_binding: if !self.demo && self.session.status == "ready" {
                self.lab_binding.as_ref().filter(|binding|self.pairs.iter().any(|pair|
                    Some(&pair.id) == self.current.as_ref() && pair.connected &&
                    pair.device.as_ref().is_some_and(|d|binding.matches_link(
                        d.adapter_name(), &d.address().to_string())))).cloned()
            } else {None},
            #[cfg(feature = "lab-wear-projection")]
            lab_wear: self.lab_wear.filter(|_|self.session.device.model.is_some_and(|m|m.number=="A3047")),
            #[cfg(feature = "lab-battery-projection")]
            lab_battery: if self.session.device.model.is_some_and(|m|m.number=="A3047") {
                self.lab_battery
            } else { Default::default() },
            #[cfg(feature = "lab-listening-modes")]
            lab_listening: crate::ipc::lab_listening::Listening::default(),
            #[cfg(feature = "lab-listening-write")]
            lab_listening_report: self.lab_listening_report,
            #[cfg(feature = "lab-conversation-awareness")]
            lab_conversation: crate::ipc::lab_conversation::Conversation::default(),
            #[cfg(feature = "lab-ca-write")]
            lab_ca_report:self.lab_ca_report,
            serials: self.session.device.details.serials.clone(),
        };
        #[cfg(feature = "lab-listening-modes")]
        if next.lab_binding.is_some() {
            next.lab_listening = crate::ipc::lab_listening::Listening::from_reducer(
                &self.modes, self.session.device.settings.get("mode").copied(),
                self.session.pending_mode().is_some());
        }
        #[cfg(feature = "lab-conversation-awareness")]
        if next.lab_binding.is_some() {
            let device = &self.session.device;
            next.lab_conversation = crate::ipc::lab_conversation::Conversation::project(
                device.model.map(|m|m.number), device.supports("conversation"),
                device.settings.get("conversation").copied(),
                device.pending_edits.control("conversation").is_some());
        }
        // Private serials can change without changing the JSON returned by Wait.
        if next.json != tx.borrow().json {
            self.revision += 1;
            next.json = serde_json::to_string(self)?;
        }
        if next != *tx.borrow() {
            tx.send_replace(next);
        }
        Ok(())
    }
}

impl App<'_> {
    pub(super) fn publish(&mut self) -> Result<()> {
        if !self.state.demo {
            self.nearby.configure(&self.state.pairs, &self.prefs);
        }
        self.state.nearby_ids = self
            .state
            .pairs
            .iter()
            .filter(|pair| self.prefs.get(Some(&pair.preference_key())).proximity)
            .map(|pair| pair.id.clone())
            .collect();
        // Acknowledge the shared wakeup before reading the wallet worker's result.
        self.state.nearby = self.nearby.snapshots(&self.state.nearby_ids);
        self.state.key_removals = self.nearby.removals(&self.state.pairs);
        self.state.history = self.history.view(
            self.preference_key().as_deref(),
            self.state.history_enabled,
            self.state.demo,
        );
        self.state.can_refresh_one = self.can_refresh_one();
        self.state.publish(&self.tx)
    }
}
