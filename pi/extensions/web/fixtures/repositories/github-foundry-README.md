# De novo Design of Biomolecular Interactions with RFdiffusion3

RFdiffusion3 (RFD3) is a diffusion method that can design protein structures 
under complex constraints. 

This repository contains both the training and inference code, and
both are described in more detail below. 

<p align="center">
  <img src="docs/.assets/overview.png" alt="All-atom design with RFD3">
</p>

> [!IMPORTANT]
> **Looking for the InputSpecification?** The complete reference for all input fields, CLI arguments, and inference sampler options is in [`docs/input.md`](./docs/input.md) ([external docs](https://rosettacommons.github.io/foundry/models/rfd3/input.html)). This covers everything from contig strings and conditioning options to diffusion sampler parameters like `num_timesteps` and `n_recycle`.

## Getting Started
1. Install RFdiffusion3. 
  If you have already installed all the models and **are not** interested in hydrogen bond conditioning skip [here](#running-inference). <br><br>
  If you have already installed all the models and **are** interested in hydrogen bond conditioning skip [here](#hydrogen-bond-conditioning)
  If you would like to install all of the foundry models (recommended), see the [foundry README](../../README.md) for instructions. <br><br>
