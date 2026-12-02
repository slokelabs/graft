{
  inputs,
  pkgs,
  system,
  ...
}:
let
  commitCheck = inputs.self.checks.${system}.git-hooks.shellHook;
in
pkgs.mkShell {
  packages = with pkgs; [
    bun
    nodejs
    openssl
  ];

  shellHook = ''
    ${commitCheck}

    if [ -d "$PWD/node_modules/.bin" ]; then
      export PATH="$PWD/node_modules/.bin:$PATH"
    fi
  '';

  buildInputs = inputs.self.checks.${system}.git-hooks.enabledPackages;
}
