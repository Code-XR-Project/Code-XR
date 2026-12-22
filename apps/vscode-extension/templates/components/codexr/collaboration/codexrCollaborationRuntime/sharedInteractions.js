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
     *   describe(state) what to tell the others, after the person's name
     */
    function createSharedInteraction(options) {
      const facet = String(options.facet);
      let latest = null;
      let latestMeta = null;
      let settled = true;
      let waiting = 0;
      let sentAt = 0;
      let applying = false;
      let retryTimer = null;
      let retries = 0;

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
        const known = latest && latest.version === entity.version && latest.source === entity.source && latest.updatedAt === entity.updatedAt;
        latest = entity;
        if (waiting > 0 || (own && tick)) {
          // This page did something later than this: its own change is on its way back.
          return;
        }
        if (known && settled) {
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
          facet, context, source: interactionSource, ...change,
        });
        if (sent && !change.tick) {
          waiting += 1;
          sentAt = Date.now();
          settled = true;
          clearRetry();
        }
        return sent;
      }

      registerEntityRuntime({
        entityKind: INTERACTION_KIND,
        entityId: facet,
        applySharedState: receive,
        publishInitialSharedState() {},
        handleCollaborationMessage(message) {
          if (message?.type === 'entity-removed') {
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
            items: options.items && latest?.context !== currentContext() ? { ...options.items(), ...change } : change,
          });
        },
        /** The person changed every entry at once. */
        shareItems(items) {
          return publish({ items, replaceItems: true });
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
        /** The scene was drawn again from nothing: put the room's state on it. */
        reapply() {
          if (latest && waiting === 0) {
            settled = false;
            latestMeta = { own: false, tick: false, late: true, by: '' };
            retries = 0;
            applyLatest();
          }
        },
        current() {
          return latest;
        },
        dispose() {
          clearRetry();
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
     *   read()    how the playback stands ({ playing, ... }), or null
     *   everyMs, silenceMs
     *   onSilence() (optional) takes over, instead of only leading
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
        },
      });

      function beat() {
        const now = options.read();
        if (!now) {
          return;
        }
        if (!now.playing) {
          // It reached its end by itself: said once, for whoever joins later.
          if (leads && !endTold) {
            endTold = true;
            interaction.tick(now);
          }
          return;
        }
        if (!leads && Date.now() - heardAt > silenceMs) {
          heardAt = Date.now();
          if (options.onSilence) {
            options.onSilence();
            return;
          }
          leads = true;
        }
        if (leads) {
          endTold = false;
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
          endTold = !now.playing;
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

    // -- Legends BabiaXR pins itself --------------------------------------------
    // babia-boats keeps a building's legend open after a click. In the modes
    // whose charts show those legends (evolution, historical comparison), the
    // same buildings are opened on everyone's chart. A building's element id is
    // its path from the disk's root, which a guest from another network must
    // not see (guestView.ts) and has rewritten on their own page: what travels
    // is the path below the chart's root. Where Code-XR draws its own
    // cards over a chart, Babia's are switched off (legend_scale 0).
    let chartPins = null;

    function sharedCharts() {
      const nodes = getDocument()?.querySelectorAll?.('[babia-boats]');
      return Array.from(nodes || []).map(function (el) {
        return { el, boats: el.components?.['babia-boats'] };
      }).filter(function (chart) {
        return chart.el.id && chart.boats?.interactions?.togglePin && chart.boats.boxes?.get
          && Number(chart.boats.data?.legend_scale ?? 1) !== 0;
      });
    }

    /** The folder every box of the chart is in, as its ids write it. */
    function chartRoot(chart) {
      let common = null;
      chart.boats.boxes.forEach(function (box) {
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
        chart.boats.boxes.forEach(function (box) {
          if (box?.id) {
            byKey.set(chart.el.id + '|' + box.id.slice(root.length), { box, chart });
          }
        });
      });
      return byKey;
    }

    function chartPinItems() {
      const items = {};
      chartBoxes(sharedCharts()).forEach(function (entry, key) {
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
          entry.chart.boats.interactions.togglePin(entry.box);
        } else if (!open && entry.box.alreadyActive) {
          entry.chart.boats.interactions.drop(entry.box);
        }
      });
      // A chart still being drawn: tried again until its buildings stand.
      return wanted.every(function (key) { return boxes.has(key); });
    }

    function handleChartClick(event) {
      const target = event?.target;
      if (!target?.id || !sharedCharts().some(function (chart) { return chart.boats.boxes.get(target.id) === target; })) {
        return;
      }
      chartBoxes(sharedCharts()).forEach(function (entry, key) {
        if (entry.box === target) {
          // Babia's own handler ran first (capture phase): this reads what it left.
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
        describe() { return 'changed the open legends'; },
      });
      doc.addEventListener('click', handleChartClick);
    }
