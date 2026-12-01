# Find the tag of a GitHub repository's newest release

Reads the `location` header that
`https://github.com/<repo>/releases/latest` redirects with and takes
what follows `/releases/tag/`. This page redirect is not subject to the
hourly request limit of GitHub's API. The lookup never throws and never
warns.

## Usage

``` r
github_latest_release_tag(repo, timeout = 5)
```

## Arguments

- repo:

  Character string. The repository, as `"owner/name"`.

- timeout:

  Number. Seconds the request may take.

## Value

Character string. The tag (e.g., `"v4.6.2"`), or `NULL` when it cannot
be found.
