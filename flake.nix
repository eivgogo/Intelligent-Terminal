{
  description = "Intelligent Terminal packages";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];

      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        rec {
          intelligent-terminal = pkgs.callPackage ./nix/package.nix { };
          default = intelligent-terminal;
        }
      );

      apps = forAllSystems (system: {
        intelligent-terminal = {
          type = "app";
          program = "${nixpkgs.lib.getExe self.packages.${system}.intelligent-terminal}";
        };
        default = self.apps.${system}.intelligentTerminal;
      });
    };
}
