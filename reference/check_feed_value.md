# Abort unless a value is a single string matching a pattern

The match is on bytes with PCRE and `\\z`, so non-ASCII text, a trailing
newline and a control character never match.

## Usage

``` r
check_feed_value(x, pattern, arg, class, hint)
```

## Arguments

- x:

  Value to check.

- pattern:

  PCRE pattern, anchored with `^` and `\\z`.

- arg:

  Argument name for the message.

- class:

  Condition class.

- hint:

  Text saying what is accepted.
