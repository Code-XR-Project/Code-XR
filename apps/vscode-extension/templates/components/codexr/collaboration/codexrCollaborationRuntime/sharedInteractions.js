// == codexrCollaborationRuntime.js | sharedInteractions (assembled per manifest.json; see COMPONENTS.md) ==
    // What one person does on the table, seen by everyone in the room (#1177):
    // the turn of a replay, a clicked card, a view switch. Every analysis goes
    // through this part; none opens its own channel. The rules
    // (docs/collaboration/shared-interactions.md):
    //   - an analysis shares only what a person did on purpose. A hover, an
    //     automatic step or a change that came from the room is never shared;
    //   - the server's order wins (sharedInteractions.ts): a change comes back
    //     to its sender, and until it does, older ones from others are skipped;
    //   - payloads carry positions, indexes and project paths, never words of
    //     the chat: they reach the guests of the tunnel as they are.
    const INTERACTION_KIND = 'interaction';
    // A change the server refused never comes back: stop waiting for it.
    const INTERACTION_ANSWER_MS = 4000;
    // What the scene could not take yet (still loading, another mode) is tried again.
    const INTERACTION_RETRY_MS = 500;
    const INTERACTION_RETRIES = 60;
    // How often a page looks whether it still shows what the room has.
    const INTERACTION_CHECK_MS = 1000;
    const INTERACTION_NOTICE_MS = 2600;
    // This page among the room's: two views of one person are two pages.
    const interactionSource = 'page-' + Math.random().toString(36).slice(2, 12);

    /** Grows when the room's table changes analysis: cards of the previous one are not this one's. */
    function tableEpoch() {
      for (const entity of shared.roomEntities.values()) {
        if (entity?.entityKind === 'analysis-view') {
          return Number(entity.viewRevision) || 0;
        }
      }
      return 0;
    }

    /**
     * One shared facet of an analysis. options:
     *   facet     'agent-flow:pin' (one per kind of interaction)
     *   context() what is on the table, equal for everyone who sees the same
     *             (a string), or null while this page shows something private
     *   apply(state, meta) draws { value, items } from the room; returns false
     *             when the scene cannot take it yet. meta: { own, tick, late, by }
     *   items()   (facets made of entries) every entry this page shows
     *   maxItems  (optional) how many entries the scene can show: of more, the room keeps the newest
     *   strayed(state) (optional) whether this page could show the room's
     *             state and does not: its scene was drawn again (a refresh, a
     *             connection that came back). It is applied again then.
     *   describe(state) what to tell the others, after the person's name
     */
    function createSharedInteraction(options) {
      const facet = String(options.facet);
      let latest = null;
      let latestMeta = null;
      let settled = true;
      let waiting = 0;
      let sentAt = 0;
      let sentOn = null;
      let applying = false;
      let retryTimer = null;
      let retries = 0;
      // What this page did and the room has not confirmed: { context, value?, items? }.
      let unconfirmed = null;
      // The same, done offline on what is off the table now: sent when it is back on it.
      let kept = null;

      function currentContext() {
        const context = client.isOfflineExport() ? null : options.context();
        return context === null || context === undefined ? null : String(context);
      }

      function clearRetry() {
        if (retryTimer !== null) {
          win.clearTimeout?.(retryTimer);
          retryTimer = null;
        }
      }

      function applyLatest() {
        clearRetry();
        if (!latest || settled) {
          return;
        }
        if (kept && currentContext() !== null) {
          const lost = kept;
          kept = null;
          if (resend(lost)) {
            return;
          }
        }
        let taken = false;
        if (currentContext() === latest.context) {
          applying = true;
          try {
            taken = options.apply(latest, latestMeta) !== false;
          } catch (error) {
            taken = true;
            win.console?.error?.('[CodeXR][Collab] Shared interaction "' + facet + '" failed:', error);
          } finally {
            applying = false;
          }
        }
        if (taken) {
          settled = true;
          return;
        }
        if (retries < INTERACTION_RETRIES && win.setTimeout) {
          retries += 1;
          retryTimer = win.setTimeout(applyLatest, INTERACTION_RETRY_MS);
          retryTimer?.unref?.();
        }
      }

      function announce(meta) {
        if (meta.own || meta.tick || meta.late || !meta.by || !settled) {
          return;
        }
        const done = options.describe?.(latest);
        if (done) {
          showNotice(meta.by + ' ' + done, INTERACTION_NOTICE_MS, true);
        }
      }

      function receive(entity, message) {
        const late = message?.source !== 'room';
        const own = entity.source === interactionSource && !late;
        const tick = entity.tick === true;
        if (late || Date.now() - sentAt > INTERACTION_ANSWER_MS) {
          waiting = 0;
        } else if (own && !tick) {
          waiting = Math.max(0, waiting - 1);
        }
        const sameVersion = latest && latest.version === entity.version && latest.source === entity.source;
        const known = sameVersion && latest.updatedAt === entity.updatedAt;
        const previous = latest;
        latest = entity;
        if (waiting > 0 || (own && tick)) {
          // This page did something later than this: its own change is on its way back.
          return;
        }
        const lost = unconfirmed || kept;
        const good = lost && (late || lost === kept) ? stillGood(lost, previous) : null;
        unconfirmed = null;
        kept = good && currentContext() === null ? good : null;
        // Done while the connection was down: it counts, except what somebody
        // else changed meanwhile. There the room's table is the good one.
        if (good && resend(good)) {
          return;
        }
        if (lost && !options.read && currentContext() !== null && entity.context !== currentContext()) {
          clearTable();
        }
        if (known && settled && !lost) {
          return;
        }
        options.heard?.(entity, own);
        // What this page did is on its table already; entries come back merged with everyone's.
        if (own && !options.items) {
          settled = true;
          clearRetry();
          return;
        }
        const samePerson = !!entity.byPeerId && entity.byPeerId === shared.peerId;
        latestMeta = {
          own,
          tick,
          late,
          by: samePerson ? '' : getPresenceLabel(shared.participants.get(entity.byPeerId)),
        };
        settled = false;
        retries = 0;
        applyLatest();
        announce(latestMeta);
      }

      function publish(change) {
        const context = currentContext();
        if (applying || context === null) {
          return false;
        }
        const sent = client.sendMessage('shared-interaction', {
          facet, context, source: interactionSource, maxItems: options.maxItems, ...change,
        });
        if (change.tick) {
          return sent;
        }
        const before = unconfirmed?.context === context ? unconfirmed : null;
        unconfirmed = { ...before, ...change, context };
        if (before?.items && change.items) {
          unconfirmed.items = { ...before.items, ...change.items };
        }
        settled = true;
        clearRetry();
        if (sent) {
          waiting += 1;
          sentAt = Date.now();
          sentOn = shared.socket;
        }
        return sent;
      }

      /** The scene was drawn again from nothing: the room's state goes on it. */
      function reapply() {
        if (latest && waiting === 0 && !unconfirmed) {
          settled = false;
          latestMeta = { own: false, tick: false, late: true, by: '' };
          retries = 0;
          applyLatest();
        }
      }

      /** The room holds nothing about what is on the table: neither does this page. */
      function clearTable() {
        applying = true;
        try {
          options.apply({ ...latest, context: currentContext(), value: null, items: {} }, { own: false, tick: false, late: true, by: '' });
        } finally {
          applying = false;
        }
      }

      function checkStrayed() {
        if (waiting > 0 && sentOn === shared.socket && sentOn?.readyState === 1 && Date.now() - sentAt > INTERACTION_ANSWER_MS) {
          // Refused: the room's table is the good one.
          waiting = 0;
          unconfirmed = null;
          reapply();
        }
        const context = currentContext();
        if (!latest || waiting > 0 || unconfirmed || kept || context === null) {
          return;
        }
        if (context !== latest.context) {
          // Entries of a table the room left, even if it is back at the same place.
          if (options.items && Object.keys(options.items()).length > 0) {
            clearTable();
          }
        } else if (retryTimer === null && options.strayed?.(latest)) {
          reapply();
        }
      }
      const checkTimer = win.setInterval?.(checkStrayed, INTERACTION_CHECK_MS) ?? null;
      checkTimer?.unref?.();

      /** Of a change the room never got, what nobody else changed since `previous`; null when nothing is left. */
      function stillGood(lost, previous) {
        if (previous?.version === latest.version) {
          return lost;
        }
        if (latest.context !== lost.context) {
          return null;
        }
        const before = previous?.context === lost.context ? previous : { value: null, items: {} };
        const same = function (one, other) { return JSON.stringify(one ?? null) === JSON.stringify(other ?? null); };
        const good = { context: lost.context };
        if (lost.value !== undefined && !options.read && same(before.value, latest.value)) {
          good.value = lost.value;
        }
        const items = Object.entries(lost.items || {}).filter(function ([key]) {
          return same(before.items?.[key], latest.items?.[key]);
        });
        if (items.length) {
          good.items = Object.fromEntries(items);
        }
        return good.value !== undefined || good.items ? good : null;
      }

      /** Sends again what the room never got, if it is still about what is on the table. */
      function resend(lost) {
        if (lost.context !== currentContext()) {
          return false;
        }
        const change = {};
        if (lost.value !== undefined) {
          // A playback went on meanwhile: it is where it is now.
          change.value = options.read ? { ...lost.value, ...options.read() } : lost.value;
        }
        if (lost.items) {
          change.items = lost.items;
        }
        return publish(change);
      }

      registerEntityRuntime({
        entityKind: INTERACTION_KIND,
        entityId: facet,
        applySharedState: receive,
        // Called when the room has no such facet.
        publishInitialSharedState() {
          const lost = unconfirmed;
          waiting = 0;
          unconfirmed = null;
          if (lost) {
            resend(lost);
          }
        },
        handleCollaborationMessage(message) {
          if (message?.type === 'entity-removed') {
            // Only a server that started again forgets it: this page tells it.
            if (latest) {
              unconfirmed = {
                context: latest.context,
                value: latest.value ?? undefined,
                ...unconfirmed,
                items: { ...latest.items, ...unconfirmed?.items },
              };
            }
            latest = null;
            settled = true;
            clearRetry();
          }
        },
      });

      return {
        /** The person did something: `value` is how it stands now. */
        share(value) {
          return publish({ value });
        },
        /** The person added (or with null, removed) one entry. */
        shareItem(key, item) {
          const change = { [key]: item === undefined ? null : item };
          // The room still holds the entries of another table, which the
          // server drops: this table's others go with the change.
          return publish({
            items: options.items && latest && latest.context !== currentContext() ? { ...options.items(), ...change } : change,
          });
        },
        /** The person changed several entries at once: `before` is what items() said until then. */
        shareItemsSince(before) {
          const after = options.items();
          const change = {};
          Object.keys(before).forEach(function (key) {
            if (after[key] === undefined) {
              change[key] = null;
            }
          });
          Object.keys(after).forEach(function (key) {
            if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) {
              change[key] = after[key];
            }
          });
          return Object.keys(change).length > 0 && publish({
            items: latest && latest.context !== currentContext() ? { ...after, ...change } : change,
          });
        },
        /** A running playback says where it is: obeyed only if nobody acted since. */
        tick(value) {
          if (waiting > 0 || !latest || latest.context !== currentContext()) {
            return false;
          }
          return publish({ value, tick: true, version: latest.version });
        },
        /** The scene is ready for what it could not take before. */
        retry() {
          retries = 0;
          applyLatest();
        },
        reapply,
        current() {
          return latest;
        },
        dispose() {
          clearRetry();
          win.clearInterval?.(checkTimer);
          client.unregisterEntityRuntime(INTERACTION_KIND, facet);
        },
      };
    }

    /**
     * A playback the room follows together. Every page runs it by itself; the
     * page that acted last leads, and tells where it is every `everyMs` so
     * the others correct a drift and a late joiner starts at the right place.
     * When the leader goes silent (its tab was closed) another page leads.
     * options, besides those of createSharedInteraction:
     *   read()    how the playback stands ({ playing, ... }), or null;
     *             `settled: false` while it is on its way somewhere
     *   everyMs, silenceMs
     *   onSilence() (optional) takes over, instead of only leading
     *   mayLead() (optional) false while this page's playback is no measure for
     *             the others (its tab is hidden, it is being filmed): it gives up the lead
     */
    function createSharedPlayback(options) {
      const everyMs = options.everyMs || 2000;
      const silenceMs = (options.silenceMs || everyMs * 4) * (1 + Math.random() * 0.5);
      let leads = false;
      let heardAt = Date.now();
      let endTold = true;

      const interaction = createSharedInteraction({
        ...options,
        heard(entity, own) {
          heardAt = Date.now();
          leads = own || entity.source === interactionSource;
          // Where it stopped is known already.
          if (!own && entity.value && !entity.value.playing && entity.value.settled !== false) {
            endTold = true;
          }
        },
      });

      function beat() {
        const now = options.read();
        if (!now) {
          return;
        }
        if (options.mayLead?.() === false) {
          // Its silence starts when it can lead again: a page that kept playing takes over first.
          leads = false;
          heardAt = Date.now();
          return;
        }
        const silent = Date.now() - heardAt > silenceMs;
        if (!now.playing) {
          // It stopped, by itself or by hand: where it ended is said once, for
          // whoever joins later and for a page that heard two people at once
          // in another order. Without a leader, any page that followed it says it.
          if ((leads || silent) && !endTold && now.settled !== false) {
            endTold = true;
            interaction.tick(now);
          }
          return;
        }
        endTold = false;
        if (!leads && silent) {
          heardAt = Date.now();
          if (options.onSilence) {
            options.onSilence();
            return;
          }
          leads = true;
        }
        if (leads) {
          interaction.tick(now);
        }
      }

      const timer = win.setInterval?.(beat, everyMs) ?? null;
      timer?.unref?.();

      return {
        ...interaction,
        /** The person used the transport: everyone goes where it stands now. */
        acted(extra) {
          const now = options.read();
          if (!now || !interaction.share({ ...now, ...extra })) {
            return false;
          }
          leads = true;
          endTold = false;
          heardAt = Date.now();
          return true;
        },
        beat,
        leads() {
          return leads;
        },
        dispose() {
          win.clearInterval?.(timer);
          interaction.dispose();
        },
      };
    }

    // -- Legends the charts pin themselves --------------------------------------
    // A city (ours or babia-boats) keeps a building's legend open after a click. In the modes
    // whose charts show those legends (evolution, historical comparison), the
    // same buildings are opened on everyone's chart. A building's element id is
    // its path from the disk's root, which a guest from another network must
    // not see (guestView.ts) and has rewritten on their own page: what travels
    // is the path below the chart's root. Where Code-XR draws its own
    // cards over a chart, the chart's are switched off (legend_scale 0).
    let chartPins = null;

    /** An analysis that is not on the table keeps its chart, hidden. */
    function onTheTable(el) {
      for (let at = el.object3D; at; at = at.parent) {
        if (at.visible === false) {
          return false;
        }
      }
      return true;
    }

    /** The cities on the table that show their own legends. */
    function sharedCharts() {
      const nodes = getDocument()?.querySelectorAll?.('[codexr-code-city], [babia-boats]');
      return Array.from(nodes || []).map(function (el) {
        return { el, city: el.components?.['codexr-code-city'] || el.components?.['babia-boats'] };
      }).filter(function (chart) {
        return chart.el.id && chart.city?.interactions?.togglePin && chart.city.boxes?.get
          && Number(chart.city.data?.legend_scale ?? 1) !== 0 && onTheTable(chart.el);
      });
    }

    /** The folder every box of the chart is in, as its ids write it. */
    function chartRoot(chart) {
      let common = null;
      chart.city.boxes.forEach(function (box) {
        const parts = String(box?.id ?? '').split('/');
        if (common === null) {
          common = parts;
          return;
        }
        let same = 0;
        while (same < common.length && common[same] === parts[same]) {
          same += 1;
        }
        common = common.slice(0, same);
      });
      return (common || []).join('/');
    }

    /** Every building of the charts by the key it travels with: `chart|path below the root`. */
    function chartBoxes(charts) {
      const byKey = new Map();
      charts.forEach(function (chart) {
        const root = chartRoot(chart);
        chart.city.boxes.forEach(function (box) {
          if (box?.id) {
            byKey.set(chart.el.id + '|' + box.id.slice(root.length), { box, chart });
          }
        });
      });
      return byKey;
    }

    function openLegends(charts) {
      let open = 0;
      charts.forEach(function (chart) {
        chart.city.boxes.forEach(function (box) { open += box?.alreadyActive ? 1 : 0; });
      });
      return open;
    }

    function chartPinItems() {
      const items = {};
      const charts = sharedCharts();
      if (openLegends(charts) === 0) {
        return items;
      }
      chartBoxes(charts).forEach(function (entry, key) {
        if (entry.box.alreadyActive) {
          items[key] = 1;
        }
      });
      return items;
    }

    function applyChartPins(state) {
      const boxes = chartBoxes(sharedCharts());
      const wanted = Object.keys(state.items || {});
      boxes.forEach(function (entry, key) {
        const open = wanted.indexOf(key) >= 0;
        if (open && !entry.box.alreadyActive) {
          entry.chart.city.interactions.togglePin(entry.box);
        } else if (!open && entry.box.alreadyActive) {
          entry.chart.city.interactions.drop(entry.box);
        }
      });
      // A chart still being drawn: tried again until its buildings stand.
      return wanted.every(function (key) { return boxes.has(key); });
    }

    /** A chart drawn again has no legend open. */
    function chartPinsStrayed(room) {
      const wanted = Object.keys(room.items || {});
      const charts = sharedCharts();
      // The usual case, told without working out every building's key.
      if (openLegends(charts) >= wanted.length) {
        return false;
      }
      const boxes = chartBoxes(charts);
      return wanted.some(function (key) { return boxes.has(key) && !boxes.get(key).box.alreadyActive; });
    }

    function handleChartClick(event) {
      const target = event?.target;
      if (!target?.id || !sharedCharts().some(function (chart) { return chart.city.boxes.get(target.id) === target; })) {
        return;
      }
      chartBoxes(sharedCharts()).forEach(function (entry, key) {
        if (entry.box === target) {
          // The chart's own handler ran first (capture phase): this reads what it left.
          chartPins.shareItem(key, target.alreadyActive ? 1 : null);
        }
      });
    }

    function shareChartPins() {
      const doc = getDocument();
      if (chartPins || !doc?.addEventListener) {
        return;
      }
      chartPins = createSharedInteraction({
        facet: 'charts:pins',
        context() { return 'table@' + tableEpoch(); },
        items: chartPinItems,
        apply: applyChartPins,
        strayed: chartPinsStrayed,
        describe() { return 'changed the open legends'; },
      });
      doc.addEventListener('click', handleChartClick);
    }
