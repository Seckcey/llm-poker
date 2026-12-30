# Model Poker

| Module | Responsibility | Depends on |
| --- | --- | --- |
| poker-dealer | Own cards, turn order, legal bets, showdown and chip accounting | |
| model-players | Give each model its own view and validate its wager and gesture | poker-dealer |
| spectator-table | Display the hand, model gestures and replays | model-players |
| paired-benchmark | Repeat each deal with the seats swapped and score completed pairs | model-players |
| lab-service | Run and verify the browser app and dealer on 8west-lab | spectator-table, paired-benchmark |

## First release

Two players, no-limit Texas Hold’em, play chips, and equal starting stacks dealt afresh each hand. Use the same dealer and agent interface for both the live table and benchmark. The browser is a spectator. A separate match controller can start, pause or step the match. A full table, tournaments with persistent chip stacks, and camera-based opponent input are outside this first release.

The dealer is the only source of truth for cards and chips. Models choose a legal wager and a visible gesture through a fixed JSON interface. The table shows model gestures as avatar pose changes and animates the chip or card movement associated with each wager. Tells mode gives opponents the named gesture through the model interface. Poker mode sends the same wager history with gestures omitted.

Use the same prompt, decision deadline, legal wager menu, and fixed stacks for both models in a pair. Hosted models use their provider’s sampling defaults. Rank by big blinds per 100 hands and show uncertainty and fault counts. A short demonstration is a playback test. Treat its ranking as provisional.

The app listens on port 3000 inside Docker, with 8west-lab publishing it to loopback port 14395. A paired connector on the player PC receives turns over HTTPS. It can call OpenAI, Anthropic, xAI, and Google directly using keys entered on the PC, or run models through local Ollama. The VM deals and scores matches.

## Verification

Run `npm test` for hand settlement, private state, seat swapping, model response validation, provider request contracts and the PC connection. Run `npm run build` for the browser bundle. Start Docker Compose, pair a PC with two models, complete a paired match, reopen a replay, and verify the web service from the VM.
