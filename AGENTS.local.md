# Notes for agents on this setup

- Look at a side panel (Tasks, Files, Changes) with `python scripts/shot.py <panel> <out.png> [--right 560]`.
  Never switch the panel by hand with `layout.select`: the person keeps their own panel open in each
  space (my-tabs records it in `data/my-tabs/store.json`), and the script puts that one back.
