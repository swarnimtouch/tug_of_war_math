
    (function () {
      'use strict';

      /* ======================================================================
         GAME CONFIGURATION & STATE
         ====================================================================== */
      const WIN_LEAD_STEPS = 5;      // Net points needed to pull ribbon to win line
      const STEP_PIXELS = 48;        // Horizontal pixels pulled per net point

      const state = {
        soundEnabled: true,
        secondsElapsed: 0,
        timerInterval: null,
        gameOver: false,
        ropeLead: 0, // Positive = Team 1 (Blue) leads, Negative = Team 2 (Red) leads
        teams: {
          1: {
            score: 0,
            input: '0',
            questionText: '2 + 5 = ?',
            answer: 7,
            wrongCooldown: false,
            wrongTimeoutId: null,
            nextQuestionTimeoutId: null,
            badgeTimeoutId: null,
            cardGlowTimeoutId: null,
            cardWrongTimeoutId: null
          },
          2: {
            score: 0,
            input: '0',
            questionText: '6 + 8 = ?',
            answer: 14,
            wrongCooldown: false,
            wrongTimeoutId: null,
            nextQuestionTimeoutId: null,
            badgeTimeoutId: null,
            cardGlowTimeoutId: null,
            cardWrongTimeoutId: null
          }
        },
        // Physics / Animation State for Smooth Tug-of-War Motion
        anim: {
          currentX: 0,
          targetX: 0,
          velocityX: 0,
          blueHeave: 0,    // > 0 when Team 1 is actively yanking backward
          redHeave: 0,     // > 0 when Team 2 is actively yanking backward
          blueStumble: 0,  // > 0 when Team 1 is yanked forward off-balance
          redStumble: 0,   // > 0 when Team 2 is yanked forward off-balance
          ribbonSwing: 0,
          particles: []
        }
      };

      const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

      /* ======================================================================
         DOM REFERENCES
         ====================================================================== */
      const timerDisplay = document.getElementById('timerDisplay');
      const soundToggleBtn = document.getElementById('soundToggleBtn');
      const soundOnIcon = document.getElementById('soundOnIcon');
      const soundOffIcon = document.getElementById('soundOffIcon');
      const fullscreenBtn = document.getElementById('fullscreenBtn');
      const resetBtn = document.getElementById('resetBtn');
      const homeBtn = document.getElementById('homeBtn');
      const toastMsg = document.getElementById('toastMsg');

      const tugRig = document.getElementById('tugRig');
      const groundShadow = document.getElementById('groundShadow');
      const centerRibbon = document.getElementById('centerRibbon');
      const blueSweatDrops = document.getElementById('blueSweatDrops');
      const redSweatDrops = document.getElementById('redSweatDrops');
      const blueWinStop = document.getElementById('blueWinStop');
      const redWinStop = document.getElementById('redWinStop');
      const blueWinLine = document.getElementById('blueWinLine');
      const redWinLine = document.getElementById('redWinLine');
      const fxLayer = document.getElementById('fxLayer');
      const pullCallout = document.getElementById('pullCallout');

      const winnerOverlay = document.getElementById('winnerOverlay');
      const winnerTitle = document.getElementById('winnerTitle');
      const winnerSubtitle = document.getElementById('winnerSubtitle');
      const playAgainBtn = document.getElementById('playAgainBtn');

      const bluePlayers = document.querySelectorAll('.blue-player');
      const redPlayers = document.querySelectorAll('.red-player');

      const teamEls = {
        1: {
          card: document.getElementById('team1Card'),
          badge: document.getElementById('team1Badge'),
          topScore: document.getElementById('topScore1'),
          question: document.getElementById('team1Question'),
          display: document.getElementById('team1Display')
        },
        2: {
          card: document.getElementById('team2Card'),
          badge: document.getElementById('team2Badge'),
          topScore: document.getElementById('topScore2'),
          question: document.getElementById('team2Question'),
          display: document.getElementById('team2Display')
        }
      };

      /* ======================================================================
         WEB AUDIO API SOUND EFFECTS
         ====================================================================== */
      let audioCtx = null;

      function ensureAudioContext() {
        if (!audioCtx) {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (AudioContextClass) {
            audioCtx = new AudioContextClass();
          }
        }
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      }

      function playTone(freq, duration, type = 'sine', volume = 0.14, delay = 0) {
        if (!state.soundEnabled) return;
        try {
          ensureAudioContext();
          if (!audioCtx) return;

          const now = audioCtx.currentTime + delay;
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();

          osc.type = type;
          osc.frequency.setValueAtTime(freq, now);

          gain.gain.setValueAtTime(volume, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

          osc.connect(gain);
          gain.connect(audioCtx.destination);

          osc.start(now);
          osc.stop(now + duration);
        } catch (err) {}
      }

      function playKeySound() {
        playTone(620, 0.06, 'triangle', 0.1);
      }

      function playPullSound() {
        // Ascending chime + rope pull whoosh
        playTone(523.25, 0.12, 'sine', 0.18, 0);
        playTone(659.25, 0.12, 'sine', 0.18, 0.07);
        playTone(880.00, 0.22, 'sine', 0.2, 0.14);
        playTone(150, 0.18, 'triangle', 0.16, 0.02);
      }

      function playWinFanfare() {
        playTone(523.25, 0.14, 'triangle', 0.22, 0);
        playTone(659.25, 0.14, 'triangle', 0.22, 0.11);
        playTone(783.99, 0.14, 'triangle', 0.22, 0.22);
        playTone(1046.5, 0.36, 'triangle', 0.25, 0.33);
      }

      function playWrongSound() {
        playTone(220, 0.14, 'sawtooth', 0.12, 0);
        playTone(185, 0.2, 'sawtooth', 0.12, 0.1);
        // Heavy yank thud as the opposite team pulls the rope
        playTone(130, 0.2, 'triangle', 0.17, 0.11);
      }

      /* ======================================================================
         TUG-OF-WAR ANIMATION ENGINE (60FPS SPRING PHYSICS + CHARACTER MOTION)
         ====================================================================== */
      function spawnPullEffects(winningTeam, causedByWrong = false) {
        const isBlue = winningTeam === 1;
        const footPositions = isBlue
          ? [71, 153, 201, 283, 331, 413]
          : [587, 669, 717, 799, 847, 929];

        // Dust clouds at pulling team's sneaker heels
        footPositions.forEach((fx) => {
          for (let i = 0; i < 2; i++) {
            state.anim.particles.push({
              type: 'dust',
              x: fx + (Math.random() * 14 - 7),
              y: 386 + (Math.random() * 6 - 3),
              vx: (isBlue ? 1 : -1) * (1.5 + Math.random() * 2.5),
              vy: -0.8 - Math.random() * 1.4,
              r: 6 + Math.random() * 6,
              life: 1.0
            });
          }
        });

        // If pulled due to wrong answer, also spawn skid dust & extra sweat on the losing team
        if (causedByWrong) {
          const losingFootPositions = isBlue
            ? [587, 669, 717, 799, 847, 929]
            : [71, 153, 201, 283, 331, 413];
          losingFootPositions.forEach((fx) => {
            state.anim.particles.push({
              type: 'dust',
              x: fx + (Math.random() * 10 - 5),
              y: 386 + (Math.random() * 4 - 2),
              vx: (isBlue ? -1 : 1) * (2.2 + Math.random() * 2.0),
              vy: -1.1 - Math.random() * 1.2,
              r: 7 + Math.random() * 5,
              life: 1.0
            });
          });
        }

        // Extra sweat droplets bursting from pulling team (or stressed losing team on wrong answer)
        const sweatTeamIsBlue = causedByWrong ? !isBlue : isBlue;
        const headXs = sweatTeamIsBlue ? [105, 235, 365] : [635, 765, 895];
        headXs.forEach((hx) => {
          state.anim.particles.push({
            type: 'sweat',
            x: hx + (sweatTeamIsBlue ? -25 : 25),
            y: 135,
            vx: (sweatTeamIsBlue ? -1 : 1) * (1.8 + Math.random() * 2),
            vy: -2.2 - Math.random() * 1.5,
            r: causedByWrong ? 6 : 5,
            life: 1.0
          });
        });
      }

      function updateDangerZoneVisuals() {
        const blueWinningHard = state.ropeLead >= WIN_LEAD_STEPS - 2;
        const redWinningHard = state.ropeLead <= -(WIN_LEAD_STEPS - 2);

        blueWinStop.setAttribute('stop-opacity', blueWinningHard ? '0.32' : '0.16');
        blueWinLine.setAttribute('opacity', blueWinningHard ? '0.95' : '0.55');
        blueWinLine.setAttribute('stroke-width', blueWinningHard ? '4.5' : '3');

        redWinStop.setAttribute('stop-opacity', redWinningHard ? '0.32' : '0.16');
        redWinLine.setAttribute('opacity', redWinningHard ? '0.95' : '0.55');
        redWinLine.setAttribute('stroke-width', redWinningHard ? '4.5' : '3');
      }

      function showPersistentLeadStatus() {
        if (state.ropeLead === 0) {
          pullCallout.className = 'pull-callout';
          return;
        }
        if (state.ropeLead < 0) {
          pullCallout.textContent = 'TEAM 2 LEADS • TEAM 1 LOSING!';
          pullCallout.className = 'pull-callout lead-red';
        } else {
          pullCallout.textContent = 'TEAM 1 LEADS • TEAM 2 LOSING!';
          pullCallout.className = 'pull-callout lead-blue';
        }
      }

      let calloutTimeout = null;
      function triggerTeamPull(teamId, options = {}) {
        const { causedByWrong = false, pulledTeam = null } = options;
        const lead = state.ropeLead;
        const clampedLead = Math.max(-WIN_LEAD_STEPS, Math.min(WIN_LEAD_STEPS, lead));

        // Negative X pulls toward Left (Blue Team 1), Positive X pulls toward Right (Red Team 2)
        state.anim.targetX = -clampedLead * STEP_PIXELS;
        updateDangerZoneVisuals();

        const heaveStrength = causedByWrong ? 1.25 : 1.0;
        const yankImpulse = causedByWrong ? 15.0 : 9.5;
        const swingAmount = causedByWrong ? 24 : 18;

        if (teamId === 1) {
          state.anim.blueHeave = heaveStrength;
          if (causedByWrong) {
            state.anim.redStumble = 1.25;
          }
          state.anim.velocityX -= yankImpulse; // Extra initial yank impulse toward Left
          state.anim.ribbonSwing = -swingAmount;
          pullCallout.textContent = causedByWrong ? 'WRONG! TEAM 1 PULLS!' : 'TEAM 1 PULLS!';
          pullCallout.className = 'pull-callout show-blue';
          teamEls[1].card.classList.add('pull-glow-blue');
          clearTimeout(state.teams[1].cardGlowTimeoutId);
          state.teams[1].cardGlowTimeoutId = setTimeout(() => teamEls[1].card.classList.remove('pull-glow-blue'), 480);
        } else {
          state.anim.redHeave = heaveStrength;
          if (causedByWrong) {
            state.anim.blueStumble = 1.25;
          }
          state.anim.velocityX += yankImpulse; // Extra initial yank impulse toward Right
          state.anim.ribbonSwing = swingAmount;
          pullCallout.textContent = causedByWrong ? 'WRONG! TEAM 2 PULLS!' : 'TEAM 2 PULLS!';
          pullCallout.className = 'pull-callout show-red';
          teamEls[2].card.classList.add('pull-glow-red');
          clearTimeout(state.teams[2].cardGlowTimeoutId);
          state.teams[2].cardGlowTimeoutId = setTimeout(() => teamEls[2].card.classList.remove('pull-glow-red'), 480);
        }

        if (causedByWrong && pulledTeam && teamEls[pulledTeam]) {
          const losingCard = teamEls[pulledTeam].card;
          losingCard.classList.remove('wrong-pull-flash');
          void losingCard.offsetWidth;
          losingCard.classList.add('wrong-pull-flash');
          clearTimeout(state.teams[pulledTeam].cardWrongTimeoutId);
          state.teams[pulledTeam].cardWrongTimeoutId = setTimeout(() => losingCard.classList.remove('wrong-pull-flash'), 480);
        }

        clearTimeout(calloutTimeout);
        calloutTimeout = setTimeout(() => {
          showPersistentLeadStatus();
        }, causedByWrong ? 1350 : 950);

        spawnPullEffects(teamId, causedByWrong);

        // Check if a team crossed the victory threshold
        if (Math.abs(lead) >= WIN_LEAD_STEPS && !state.gameOver) {
          state.gameOver = true;
          clearInterval(state.timerInterval);
          setTimeout(() => {
            playWinFanfare();
            const winnerNum = lead >= WIN_LEAD_STEPS ? 1 : 2;
            winnerTitle.textContent = `Team ${winnerNum} Wins!`;
            winnerTitle.style.color = winnerNum === 1 ? '#0d5bb5' : '#d32f2f';
            const scoreLine = `Final Score: Team 1 (${state.teams[1].score}) – Team 2 (${state.teams[2].score})`;
            winnerSubtitle.textContent = causedByWrong && pulledTeam
              ? `Team ${pulledTeam} got pulled across the line! ${scoreLine}`
              : scoreLine;
            winnerOverlay.classList.add('active');
          }, 520);
        }
      }

      function renderParticles() {
        let html = '';
        for (let i = state.anim.particles.length - 1; i >= 0; i--) {
          const p = state.anim.particles[i];
          p.x += p.vx;
          p.y += p.vy;
          if (p.type === 'sweat') {
            p.vy += 0.18; // gravity
          } else {
            p.r += 0.35;
          }
          p.life -= 0.032;

          if (p.life <= 0) {
            state.anim.particles.splice(i, 1);
            continue;
          }

          if (p.type === 'dust') {
            html += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.r.toFixed(1)}" fill="#d7ccc8" opacity="${(p.life * 0.65).toFixed(2)}" />`;
          } else {
            html += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.r.toFixed(1)}" fill="#29b6f6" opacity="${p.life.toFixed(2)}" />`;
          }
        }
        fxLayer.innerHTML = html;
      }

      let lastFrameTime = performance.now();
      function animateTugOfWar(now) {
        const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
        lastFrameTime = now;
        const t = now * 0.001;
        const reduceMotion = reducedMotionQuery.matches;

        // 1. Spring-Damper Physics for Rope Horizontal Displacement
        const stiffness = 65;
        const damping = 9.5;
        const force = (state.anim.targetX - state.anim.currentX) * stiffness;
        state.anim.velocityX = (state.anim.velocityX + force * dt) * Math.exp(-damping * dt);
        state.anim.currentX += state.anim.velocityX * dt;

        // Micro tug struggle oscillation (dampened under prefers-reduced-motion)
        const struggleAmp = reduceMotion ? 0 : 1;
        const struggleOffset = (Math.sin(t * 7.5) * 2.4 + Math.sin(t * 13) * 0.9) * struggleAmp;
        const rigX = state.anim.currentX + struggleOffset;

        tugRig.setAttribute('transform', `translate(${rigX.toFixed(2)}, 0)`);
        groundShadow.setAttribute('cx', (500 + rigX * 0.75).toFixed(1));

        // 2. Decay Active Heave & Stumble States
        state.anim.blueHeave = Math.max(0, state.anim.blueHeave - dt * 1.65);
        state.anim.redHeave = Math.max(0, state.anim.redHeave - dt * 1.65);
        state.anim.blueStumble = Math.max(0, state.anim.blueStumble - dt * 1.35);
        state.anim.redStumble = Math.max(0, state.anim.redStumble - dt * 1.35);
        state.anim.ribbonSwing *= Math.exp(-6 * dt);

        // 3. Animate Individual Characters (Lean back on pull, lurch forward when yanked or trailing!)
        const blueIdlePulse = reduceMotion ? 0 : Math.sin(t * 6.8);
        const redIdlePulse = reduceMotion ? 0 : Math.sin(t * 6.8 + Math.PI);
        const clampedLeadForLean = Math.max(-WIN_LEAD_STEPS, Math.min(WIN_LEAD_STEPS, state.ropeLead));
        const persistentLean = -clampedLeadForLean * 1.15; // Negative when Blue leads (Blue leans back, Red leans forward)

        // Blue Team leans backward (negative angle) when pulling; lurches forward (positive) when pulled/stumbling
        const bluePullAngle = persistentLean - state.anim.blueHeave * 11 + state.anim.redHeave * 5 + state.anim.blueStumble * 10 + blueIdlePulse * 1.6;
        const blueBobY = Math.abs(blueIdlePulse) * 2.2 + state.anim.blueHeave * 4.5 + state.anim.blueStumble * 5.0;

        bluePlayers.forEach((el) => {
          const base = el.id === 'blueP1' ? [105, 290]
            : el.id === 'blueP2' ? [235, 290]
            : el.id === 'blueP3' ? [365, 290]
            : null;

          if (base) {
            el.setAttribute(
              'transform',
              `translate(${base[0]}, ${(base[1] + blueBobY).toFixed(2)}) rotate(${bluePullAngle.toFixed(2)})`
            );
          } else {
            // Arm layers follow subtle vertical bob
            el.setAttribute('transform', `translate(0, ${blueBobY.toFixed(2)})`);
          }
        });

        // Red Team leans backward (positive angle) when pulling; lurches forward (negative) when pulled/stumbling
        const redPullAngle = persistentLean + state.anim.redHeave * 11 - state.anim.blueHeave * 5 - state.anim.redStumble * 10 + redIdlePulse * 1.6;
        const redBobY = Math.abs(redIdlePulse) * 2.2 + state.anim.redHeave * 4.5 + state.anim.redStumble * 5.0;

        redPlayers.forEach((el) => {
          const base = el.id === 'redP1' ? [635, 290]
            : el.id === 'redP2' ? [765, 290]
            : el.id === 'redP3' ? [895, 290]
            : null;

          if (base) {
            el.setAttribute(
              'transform',
              `translate(${base[0]}, ${(base[1] + redBobY).toFixed(2)}) rotate(${redPullAngle.toFixed(2)})`
            );
          } else {
            el.setAttribute('transform', `translate(0, ${redBobY.toFixed(2)})`);
          }
        });

        // 4. Center Red Ribbon Pendulum Swing
        const ribbonAngle = state.anim.ribbonSwing + (reduceMotion ? 0 : Math.sin(t * 8) * 3);
        centerRibbon.setAttribute('transform', `translate(500, 268) rotate(${ribbonAngle.toFixed(2)})`);

        // 5. Sweat Drops Pulse (Grow larger on the team that is trailing or getting yanked)
        const blueTrailingBoost = state.ropeLead <= -2 ? 0.22 : 0;
        const redTrailingBoost = state.ropeLead >= 2 ? 0.22 : 0;
        const sweatPulse = reduceMotion ? 0 : Math.sin(t * 7) * 0.1;
        const sweatScaleB = 1 + sweatPulse + state.anim.redHeave * 0.35 + state.anim.blueStumble * 0.55 + blueTrailingBoost;
        const sweatScaleR = 1 - sweatPulse + state.anim.blueHeave * 0.35 + state.anim.redStumble * 0.55 + redTrailingBoost;
        blueSweatDrops.setAttribute('transform', `translate(132, ${(130 + blueBobY).toFixed(1)}) scale(${sweatScaleB.toFixed(2)})`);
        redSweatDrops.setAttribute('transform', `translate(876, ${(130 + redBobY).toFixed(1)}) scale(${sweatScaleR.toFixed(2)})`);

        // 6. Render Dust & Sweat Burst Particles
        if (state.anim.particles.length > 0 || fxLayer.innerHTML !== '') {
          renderParticles();
        }

        requestAnimationFrame(animateTugOfWar);
      }

      /* ======================================================================
         MATH PROBLEM GENERATOR
         ====================================================================== */
      function generateMathProblem() {
        const isAddition = Math.random() < 0.65;
        if (isAddition) {
          const a = Math.floor(Math.random() * 12) + 1;
          const b = Math.floor(Math.random() * 12) + 1;
          return {
            text: `${a} + ${b} = ?`,
            answer: a + b
          };
        } else {
          const b = Math.floor(Math.random() * 10) + 1;
          const ans = Math.floor(Math.random() * 12) + 1;
          const a = b + ans;
          return {
            text: `${a} - ${b} = ?`,
            answer: ans
          };
        }
      }

      /* ======================================================================
         UI RENDER & INPUT LOGIC
         ====================================================================== */
      function updateTeamUI(teamId) {
        const team = state.teams[teamId];
        const els = teamEls[teamId];

        els.badge.textContent = team.score;
        els.topScore.textContent = team.score;
        els.question.textContent = team.questionText;
        els.display.textContent = team.input;
      }

      function clearTeamWrongFeedback(teamId) {
        const team = state.teams[teamId];
        if (team.wrongTimeoutId) {
          clearTimeout(team.wrongTimeoutId);
          team.wrongTimeoutId = null;
        }
        team.wrongCooldown = false;
        teamEls[teamId].display.classList.remove('shake');
      }

      function handleTeamKey(teamId, key) {
        if (state.gameOver) return;

        const team = state.teams[teamId];
        if (team.nextQuestionTimeoutId) return;
        const displayEl = teamEls[teamId].display;

        if (key === 'C') {
          playKeySound();
          clearTeamWrongFeedback(teamId);
          team.input = '0';
          displayEl.classList.remove('correct-flash');
          updateTeamUI(teamId);
          return;
        }

        if (key === 'ENTER') {
          if (team.wrongCooldown) return;

          const enteredVal = parseInt(team.input, 10);
          if (enteredVal === team.answer) {
            // Correct Answer -> Pull Rope Toward Answering Team!
            playPullSound();
            team.score += 1;
            state.ropeLead = state.teams[1].score - state.teams[2].score;
            displayEl.classList.remove('shake');
            displayEl.classList.add('correct-flash');

            // Pop score badge
            const badge = teamEls[teamId].badge;
            badge.classList.add('badge-pop');
            clearTimeout(team.badgeTimeoutId);
            team.badgeTimeoutId = setTimeout(() => badge.classList.remove('badge-pop'), 240);

            // Trigger character pull animation
            triggerTeamPull(teamId, { causedByWrong: false });

            // Generate next question shortly
            clearTimeout(team.nextQuestionTimeoutId);
            team.nextQuestionTimeoutId = setTimeout(() => {
              team.nextQuestionTimeoutId = null;
              displayEl.classList.remove('correct-flash');
              const nextQ = generateMathProblem();
              team.questionText = nextQ.text;
              team.answer = nextQ.answer;
              team.input = '0';
              updateTeamUI(teamId);
            }, 220);

            updateTeamUI(teamId);
          } else {
            // Wrong Answer -> Opposite Team Scores & Pulls This Team Toward Them!
            const oppositeTeamId = teamId === 1 ? 2 : 1;
            const oppTeam = state.teams[oppositeTeamId];
            oppTeam.score += 1;
            state.ropeLead = state.teams[1].score - state.teams[2].score;
            updateTeamUI(oppositeTeamId);

            // Pop opposite team's score badge so kids clearly see the other team gained ground
            const oppBadge = teamEls[oppositeTeamId].badge;
            oppBadge.classList.add('badge-pop');
            clearTimeout(oppTeam.badgeTimeoutId);
            oppTeam.badgeTimeoutId = setTimeout(() => oppBadge.classList.remove('badge-pop'), 240);

            playWrongSound();
            clearTeamWrongFeedback(teamId);
            team.wrongCooldown = true;
            void displayEl.offsetWidth;
            displayEl.classList.add('shake');

            triggerTeamPull(oppositeTeamId, {
              causedByWrong: true,
              pulledTeam: teamId
            });

            setTimeout(() => {
              team.wrongCooldown = false;
            }, 180);

            team.wrongTimeoutId = setTimeout(() => {
              team.wrongCooldown = false;
              team.wrongTimeoutId = null;
              displayEl.classList.remove('shake');
              team.input = '0';
              updateTeamUI(teamId);
            }, 380);
          }
          return;
        }

        // Numeric Digit (0-9)
        if (/^[0-9]$/.test(key)) {
          playKeySound();
          if (team.wrongCooldown) {
            clearTeamWrongFeedback(teamId);
            team.input = key;
          } else if (team.input === '0') {
            team.input = key;
          } else if (team.input.length < 4) {
            team.input += key;
          }
          updateTeamUI(teamId);
        }
      }

      /* ======================================================================
         TRUE MULTI-TOUCH INPUT ENGINE (INDEPENDENT SIMULTANEOUS POINTERS)
         ====================================================================== */
      const activePointers = new Map(); // pointerId -> { btn, teamId, key }
      const btnPressCounts = new WeakMap(); // btn -> active touch count

      function pressKeyButton(pointerId, btn, teamId, key) {
        if (activePointers.has(pointerId)) return;

        activePointers.set(pointerId, { btn, teamId, key });
        const nextCount = (btnPressCounts.get(btn) || 0) + 1;
        btnPressCounts.set(btn, nextCount);
        btn.classList.add('is-pressed');

        // Mark button so any delayed synthetic click from this tap doesn't double-fire
        btn._ignoreNextClick = true;
        clearTimeout(btn._ignoreClickTimer);
        btn._ignoreClickTimer = setTimeout(() => {
          btn._ignoreNextClick = false;
        }, 450);

        handleTeamKey(teamId, key);
      }

      function releasePointer(pointerId) {
        const entry = activePointers.get(pointerId);
        if (!entry) return;
        activePointers.delete(pointerId);

        const nextCount = Math.max(0, (btnPressCounts.get(entry.btn) || 1) - 1);
        btnPressCounts.set(entry.btn, nextCount);
        if (nextCount === 0) {
          entry.btn.classList.remove('is-pressed');
        }
      }

      function releaseAllPointers() {
        Array.from(activePointers.keys()).forEach((id) => releasePointer(id));
      }

      // Attach independent multi-touch & pointer handlers to both team keypads
      document.querySelectorAll('.keypad-grid').forEach((grid) => {
        const teamId = Number(grid.getAttribute('data-team'));

        if (window.PointerEvent) {
          grid.addEventListener('pointerdown', (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            const btn = e.target.closest('.key-btn');
            if (!btn) return;
            if (e.pointerType === 'touch') {
              e.preventDefault(); // Prevent browser touch delay, zoom, or scroll interference
            }
            const key = btn.getAttribute('data-key');
            pressKeyButton(e.pointerId, btn, teamId, key);
          });
        } else {
          // Fallback for legacy touch-only browsers without Pointer Events
          grid.addEventListener('touchstart', (e) => {
            let handled = false;
            for (let i = 0; i < e.changedTouches.length; i++) {
              const touch = e.changedTouches[i];
              const target = document.elementFromPoint(touch.clientX, touch.clientY) || e.target;
              const btn = target && target.closest ? target.closest('.key-btn') : null;
              if (btn && grid.contains(btn)) {
                handled = true;
                pressKeyButton(`touch-${touch.identifier}`, btn, teamId, btn.getAttribute('data-key'));
              }
            }
            if (handled) e.preventDefault();
          }, { passive: false });

          grid.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            const btn = e.target.closest('.key-btn');
            if (!btn) return;
            pressKeyButton('mouse-primary', btn, teamId, btn.getAttribute('data-key'));
          });
        }

        // Preserve keyboard/accessibility click activation without duplicating pointer/touch taps
        grid.addEventListener('click', (e) => {
          const btn = e.target.closest('.key-btn');
          if (!btn) return;
          const isKeyboardOrAT = e.detail === 0 && (e.pointerId === undefined || e.pointerId === -1);
          if (!isKeyboardOrAT && btn._ignoreNextClick) {
            btn._ignoreNextClick = false;
            clearTimeout(btn._ignoreClickTimer);
            return;
          }
          btn._ignoreNextClick = false;
          const key = btn.getAttribute('data-key');
          handleTeamKey(teamId, key);
        });
      });

      if (window.PointerEvent) {
        window.addEventListener('pointerup', (e) => releasePointer(e.pointerId));
        window.addEventListener('pointercancel', (e) => releasePointer(e.pointerId));
      } else {
        window.addEventListener('touchend', (e) => {
          for (let i = 0; i < e.changedTouches.length; i++) {
            releasePointer(`touch-${e.changedTouches[i].identifier}`);
          }
        });
        window.addEventListener('touchcancel', (e) => {
          for (let i = 0; i < e.changedTouches.length; i++) {
            releasePointer(`touch-${e.changedTouches[i].identifier}`);
          }
        });
        window.addEventListener('mouseup', () => releasePointer('mouse-primary'));
      }
      window.addEventListener('blur', releaseAllPointers);

      // Keyboard Support: Number keys control Team 1
      document.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT') return;
        if (e.key >= '0' && e.key <= '9') {
          handleTeamKey(1, e.key);
        } else if (e.key === 'Backspace' || e.key.toLowerCase() === 'c') {
          handleTeamKey(1, 'C');
        } else if (e.key === 'Enter') {
          e.preventDefault();
          handleTeamKey(1, 'ENTER');
        }
      });

      /* ======================================================================
         TIMER LOGIC
         ====================================================================== */
      function formatTime(totalSeconds) {
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
      }

      function startTimer() {
        clearInterval(state.timerInterval);
        state.timerInterval = setInterval(() => {
          state.secondsElapsed += 1;
          timerDisplay.textContent = formatTime(state.secondsElapsed);
        }, 1000);
      }

      /* ======================================================================
         TOP BAR & BOTTOM CONTROLS
         ====================================================================== */
      let toastTimeout = null;
      function showToast(message) {
        toastMsg.textContent = message;
        toastMsg.classList.add('show');
        clearTimeout(toastTimeout);
        toastTimeout = setTimeout(() => {
          toastMsg.classList.remove('show');
        }, 2000);
      }

      function resetGame(withNewQuestions = true) {
        playKeySound();
        state.gameOver = false;
        state.ropeLead = 0;
        winnerOverlay.classList.remove('active');

        clearTimeout(calloutTimeout);
        pullCallout.className = 'pull-callout';

        [1, 2].forEach((id) => {
          clearTeamWrongFeedback(id);
          clearTimeout(state.teams[id].nextQuestionTimeoutId);
          state.teams[id].nextQuestionTimeoutId = null;
          clearTimeout(state.teams[id].badgeTimeoutId);
          clearTimeout(state.teams[id].cardGlowTimeoutId);
          clearTimeout(state.teams[id].cardWrongTimeoutId);
          teamEls[id].display.classList.remove('correct-flash');
          teamEls[id].badge.classList.remove('badge-pop');
          teamEls[id].card.classList.remove('pull-glow-blue', 'pull-glow-red', 'wrong-pull-flash');
        });
        releaseAllPointers();

        state.secondsElapsed = 0;
        timerDisplay.textContent = '00:00';
        startTimer();

        state.teams[1].score = 0;
        state.teams[1].input = '0';
        state.teams[2].score = 0;
        state.teams[2].input = '0';

        // Reset rope back to center line
        state.anim.targetX = 0;
        state.anim.velocityX = 0;
        state.anim.blueHeave = 0;
        state.anim.redHeave = 0;
        state.anim.blueStumble = 0;
        state.anim.redStumble = 0;
        state.anim.particles = [];
        updateDangerZoneVisuals();

        if (withNewQuestions) {
          const q1 = generateMathProblem();
          const q2 = generateMathProblem();
          state.teams[1].questionText = q1.text;
          state.teams[1].answer = q1.answer;
          state.teams[2].questionText = q2.text;
          state.teams[2].answer = q2.answer;
        } else {
          state.teams[1].questionText = '2 + 5 = ?';
          state.teams[1].answer = 7;
          state.teams[2].questionText = '6 + 8 = ?';
          state.teams[2].answer = 14;
        }

        updateTeamUI(1);
        updateTeamUI(2);
      }

      resetBtn.addEventListener('click', () => {
        resetGame(true);
        showToast('Match Reset!');
      });

      playAgainBtn.addEventListener('click', () => {
        resetGame(true);
      });

      homeBtn.addEventListener('click', () => {
        resetGame(false);
        showToast('Returned to Start');
      });

      // Sound Toggle
      soundToggleBtn.addEventListener('click', () => {
        state.soundEnabled = !state.soundEnabled;
        soundOnIcon.style.display = state.soundEnabled ? 'block' : 'none';
        soundOffIcon.style.display = state.soundEnabled ? 'none' : 'block';

        if (state.soundEnabled) {
          ensureAudioContext();
          playKeySound();
          showToast('Sound On');
        } else {
          showToast('Sound Muted');
        }
      });

      // Fullscreen Toggle (Cross-browser: Chrome, Edge, Firefox, Safari)
      fullscreenBtn.addEventListener('click', () => {
        playKeySound();
        const docEl = document.documentElement;
        const isFs = document.fullscreenElement || document.webkitFullscreenElement;
        if (!isFs) {
          const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
          if (req) {
            Promise.resolve(req.call(docEl)).catch(() => {
              showToast('Fullscreen unavailable on this device');
            });
          } else {
            showToast('Fullscreen unavailable on this device');
          }
        } else {
          const exit = document.exitFullscreen || document.webkitExitFullscreen;
          if (exit) {
            Promise.resolve(exit.call(document)).catch(() => {});
          }
        }
      });

      /* ======================================================================
         INITIALIZATION
         ====================================================================== */
      updateTeamUI(1);
      updateTeamUI(2);
      startTimer();
      requestAnimationFrame(animateTugOfWar);
    })();