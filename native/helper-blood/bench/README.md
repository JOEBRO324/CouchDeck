# Blood and Rust on the same work

The heaviest thing the helper does: read a long `reg query ... /s` answer into a list of programs, and look up which of
5,000 running programs belong to 250 games. `make-input.js` writes the input; both programs read it, do each part 40
times and print the milliseconds, and the same check numbers.
