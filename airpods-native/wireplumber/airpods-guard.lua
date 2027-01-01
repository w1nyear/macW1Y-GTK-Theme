-- AirPods Native: a notification sound must not take AirPods away from another host.
-- A new Notification/Event stream is refused (never moved to speakers) when its
-- target is the guarded headset, unless Fedora is already playing through it or
-- the service reports that no other host is connected. Unknown means refuse.
-- Streams without a media.role cannot be recognised and are left alone.

local lutils = require ("linking-utils")
local cutils = require ("common-utils")
local log = Log.open_topic ("s-airpods-guard")

local args = ...
local prefix = args:parse ()["node.prefix"]

local NOISE = { notification = true, event = true, alert = true }
local CALLS = { phone = true, communication = true }

SimpleEventHook {
  name = "linking/airpods-guard",
  after = { "linking/find-best-target", "linking/get-filter-from-target" },
  before = "linking/prepare-link",
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "select-target" },
    },
  },
  execute = function (event)
    local _, _, si, si_props, si_flags, target =
        lutils:unwrap_select_target_event (event)

    if not target or si_flags.peer_id then return end
    if si_props ["media.class"] ~= "Stream/Output/Audio" then return end

    local role = (si_props ["media.role"] or ""):lower ()
    local metadata = cutils.get_default_metadata_object ()
    -- "hold": another host is playing and nobody is at the computer, so any new
    -- sound started by itself. Calls must still get through.
    local hold = not CALLS [role] and metadata ~= nil
        and metadata:find (0, "airpods-native.hold") == "true"
    if not hold and not NOISE [role] then return end

    local name = target.properties ["node.name"]
    if not name then return end
    -- EasyEffects forwards its sink to the default output, so it can lead to AirPods too.
    local guarded = name:sub (1, #prefix) == prefix
    if name == "easyeffects_sink" and metadata then
      local default = metadata:find (0, "default.audio.sink")
      guarded = default ~= nil and default:find (prefix, 1, true) ~= nil
    end
    if not guarded then return end

    local target_node = target:get_associated_proxy ("node")
    if target_node and target_node:get_state () == "running" then return end

    if metadata and metadata:find (0, "airpods-native.alone") == "true" then return end

    log:notice (si, "refusing " .. (hold and "unattended" or role) .. " stream " ..
        tostring (si_props ["node.name"]) .. " for " .. name)
    local node = si:get_associated_proxy ("node")
    lutils.sendClientError (event, node, -13, "AirPods are in use by another device")
    node:request_destroy ()
    event:stop_processing ()
  end
}:register ()
